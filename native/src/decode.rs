use crate::engine::Result;
use cvit_speech_core::SAMPLE_RATE;
use sha2::{Digest, Sha256};
use std::{
    fmt,
    fs::File,
    io::{self, BufReader, Read},
    path::Path,
    process::{Child, ChildStdout, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

pub const MAX_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_SECONDS: f64 = 3.0 * 60.0 * 60.0;

#[derive(Debug)]
pub enum MediaError {
    Format,
    Duration,
}

impl MediaError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Format => "format",
            Self::Duration => "duration",
        }
    }
}

impl fmt::Display for MediaError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Format => "Expected WAV or Ogg audio",
            Self::Duration => "Recording exceeds the configured duration or has an invalid duration",
        })
    }
}

impl std::error::Error for MediaError {}

struct DecoderProcess(Child);

impl DecoderProcess {
    fn wait(&mut self) -> Result<()> {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if let Some(status) = self.0.try_wait()? {
                return if status.success() {
                    Ok(())
                } else {
                    Err("Audio decoder failed".into())
                };
            }
            if Instant::now() >= deadline {
                return Err("Audio decoder timed out".into());
            }
            thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for DecoderProcess {
    fn drop(&mut self) {
        if let Ok(None) = self.0.try_wait() {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

pub struct Recording {
    pub sha256: String,
    pub seconds: f64,
    pub container: &'static str,
}

impl Recording {
    pub fn inspect(audio: &Path) -> Result<Self> {
        Self::inspect_with_limits(audio, MAX_BYTES, MAX_SECONDS)
    }

    pub fn inspect_with_limits(audio: &Path, max_bytes: u64, max_seconds: f64) -> Result<Self> {
        if max_bytes == 0 || !max_seconds.is_finite() || max_seconds <= 0.0 {
            return Err("Expected positive recording limits".into());
        }
        let mut file = File::open(audio)?;
        let info = file.metadata()?;
        if !info.is_file() || info.len() > max_bytes {
            return Err("Audio must be a local file within the configured byte limit".into());
        }
        let mut signature = [0; 12];
        if info.len() < signature.len() as u64 {
            return Err(MediaError::Format.into());
        }
        file.read_exact(&mut signature)?;
        let container = if signature.starts_with(b"OggS") {
            "ogg"
        } else if signature.starts_with(b"RIFF") && &signature[8..] == b"WAVE" {
            "wav"
        } else {
            return Err(MediaError::Format.into());
        };

        let mut process = DecoderProcess(
            command("ffprobe")
                .args([
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "file,pipe",
                    "-show_entries",
                    "format=duration",
                    "-f",
                    container,
                    "-of",
                    "default=noprint_wrappers=1:nokey=1",
                    "-i",
                ])
                .arg(audio)
                .spawn()?,
        );
        process.wait()?;
        let mut output = String::new();
        process
            .0
            .stdout
            .take()
            .ok_or("Missing probe output")?
            .take(128)
            .read_to_string(&mut output)?;
        let seconds: f64 = output.trim().parse()?;
        if !(seconds > 0.0 && seconds <= max_seconds) {
            return Err(MediaError::Duration.into());
        }

        let mut hash = Sha256::new();
        hash.update(signature);
        let bytes = io::copy(
            &mut file.take(info.len() - signature.len() as u64 + 1),
            &mut hash,
        )?;
        if bytes + signature.len() as u64 != info.len() {
            return Err("Audio size changed while reading".into());
        }
        Ok(Self {
            sha256: format!("{:x}", hash.finalize()),
            seconds,
            container,
        })
    }

    pub fn decode(&self, audio: &Path) -> Result<DecodedAudio> {
        DecodedAudio::open(audio, Some(self.container), Some(self.seconds))
    }
}

pub struct DecodedAudio {
    pub stdout: BufReader<ChildStdout>,
    process: DecoderProcess,
}

impl DecodedAudio {
    pub fn open(audio: &Path, container: Option<&str>, duration: Option<f64>) -> Result<Self> {
        let mut decoder = command("ffmpeg");
        decoder.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-protocol_whitelist",
            "file,pipe",
        ]);
        if let Some(container) = container {
            decoder.args(["-f", container]);
        }
        decoder.arg("-i").arg(audio);
        if let Some(seconds) = duration {
            decoder.args(["-t", &seconds.to_string()]);
        }
        let mut process = DecoderProcess(
            decoder
                .args([
                    "-map",
                    "0:a:0",
                    "-vn",
                    "-ac",
                    "1",
                    "-ar",
                    &SAMPLE_RATE.to_string(),
                    "-f",
                    "f32le",
                    "pipe:1",
                ])
                .spawn()?,
        );
        let stdout = process.0.stdout.take().ok_or("Missing decoder output")?;
        Ok(Self {
            stdout: BufReader::new(stdout),
            process,
        })
    }

    pub fn finish(mut self) -> Result<()> {
        self.process.wait()
    }
}

pub fn source_sha256(audio: &Path) -> Result<String> {
    let mut file = File::open(audio)?;
    if !file.metadata()?.is_file() {
        return Err("Expected a regular input file".into());
    }
    let mut hash = Sha256::new();
    io::copy(&mut file, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

fn command(program: &str) -> Command {
    let mut command = Command::new(program);
    // Keep private paths and file content out of decoder diagnostics.
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    command
}
