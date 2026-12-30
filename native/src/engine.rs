use cvit_speech_core::{DEFAULT_BEAM, Files, Models, SAMPLE_RATE, Transcription};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path, time::Instant};

pub const MAX_PCM_BYTES: usize = 120 * SAMPLE_RATE as usize * size_of::<f32>();

pub type Error = Box<dyn std::error::Error + Send + Sync>;
pub type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Word {
    pub text: String,
    pub start: f64,
    pub end: f64,
    pub join: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Inference {
    pub inference_ms: f64,
    pub words: Vec<Word>,
}

pub struct Engine {
    model: Models,
    detector: std::cell::OnceCell<cvit_speech_core::lid::Model>,
    detector_path: std::path::PathBuf,
}

pub struct ModelFiles {
    detector_path: std::path::PathBuf,
    asr: Vec<u8>,
    vad: Vec<u8>,
}

impl ModelFiles {
    pub fn read(asr: &Path, vad: &Path) -> Result<Self> {
        Ok(Self {
            detector_path: asr.with_file_name("tinylid.bin"),
            asr: fs::read(asr)?,
            vad: fs::read(vad)?,
        })
    }

    pub fn load(&self, threads: usize) -> Result<Engine> {
        let mut model = Models::load(Files {
            asr: &self.asr,
            vad: &self.vad,
        })?;
        model.set_threads(threads);
        Ok(Engine {
            model,
            detector: Default::default(),
            detector_path: self.detector_path.clone(),
        })
    }
}

pub fn recognize(engine: &Engine, raw: &[u8], languages: &[&str]) -> Result<Inference> {
    if raw.is_empty() || raw.len() > MAX_PCM_BYTES || !raw.len().is_multiple_of(4) {
        return Err("Invalid PCM size".into());
    }
    let pcm: Vec<_> = raw
        .as_chunks::<4>()
        .0
        .iter()
        .copied()
        .map(f32::from_le_bytes)
        .collect();
    if pcm.iter().any(|sample| !sample.is_finite()) {
        return Err("Nonfinite PCM".into());
    }
    let started = Instant::now();
    let mut words = Vec::new();
    let mut offset = 0;
    while offset < pcm.len() {
        let rest = &pcm[offset..];
        let (audio, language) = match languages {
            [language] => (rest, language.to_string()),
            ["uk", "en"] => {
                if engine.detector.get().is_none() {
                    let bytes = fs::read(&engine.detector_path)?;
                    let detector = cvit_speech_core::lid::Model::from_bytes(&bytes)?;
                    engine.detector.get_or_init(|| detector);
                }
                let audio = &rest[..cvit_speech_core::language_span(rest)];
                let detector = engine.detector.get().ok_or("Missing language detector")?;
                let (language, _) = detector
                    .detect(audio, languages)
                    .ok_or("Language unknown")?;
                (audio, language)
            }
            _ => return Err("Invalid languages".into()),
        };
        let mut file = Transcription::new(&engine.model, &language, DEFAULT_BEAM)?;
        file.push(audio);
        file.finish();
        let shift = offset as f32 / SAMPLE_RATE as f32;
        for mut word in file.flatten() {
            word.start += shift;
            word.end += shift;
            words.push(Word {
                text: word.text,
                start: json_time(word.start)?,
                end: json_time(word.end)?,
                join: word.join,
            });
        }
        offset += audio.len();
    }
    validate_words(&words, pcm.len() as f64 / f64::from(SAMPLE_RATE))?;
    Ok(Inference {
        inference_ms: started.elapsed().as_secs_f64() * 1000.0,
        words,
    })
}

pub fn validate_words(words: &[Word], duration: f64) -> Result<()> {
    if words.len() as f64 > duration * 30.0 + 100.0 {
        return Err("Invalid word count".into());
    }
    let mut previous = 0.0;
    for word in words {
        if word.text.trim().is_empty()
            || word.text.chars().count() > 1000
            || !(previous <= word.start && word.start <= word.end && word.end <= duration + 0.5)
        {
            return Err("Invalid word timestamps or text".into());
        }
        previous = word.start;
    }
    Ok(())
}

// The executor protocol has always used the shortest f32 decimal. Preserve those
// values when the coordinator shifts them to absolute times in f64.
fn json_time(seconds: f32) -> Result<f64> {
    if !seconds.is_finite() {
        return Err("Nonfinite word timestamp".into());
    }
    Ok(seconds.to_string().parse()?)
}
