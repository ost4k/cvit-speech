use crate::{
    decode::Recording,
    engine::{ModelFiles, Result, Word, recognize},
};
use cvit_speech_core::{
    SAMPLE_RATE, languages,
    window::{Cursor, OVERLAP_SECONDS, Ownership, WINDOW_SECONDS},
};
use serde::Serialize;
use std::{
    io::{BufRead, Read},
    path::Path,
    sync::{Arc, Mutex, mpsc},
    thread,
};

const PCM_BYTES_PER_SECOND: usize = SAMPLE_RATE as usize * size_of::<f32>();

pub struct Window {
    pub index: usize,
    pub pcm: Vec<u8>,
    pub ownership: Ownership,
}

pub struct Windows<R> {
    input: R,
    pcm: Vec<u8>,
    cursor: Cursor,
    finished: bool,
}

impl<R: BufRead> Windows<R> {
    pub fn new(input: R, seconds: u32, overlap: u32) -> Result<Self> {
        let cursor = Cursor::new(seconds, overlap).ok_or("Invalid audiobook window limits")?;
        Ok(Self {
            input,
            pcm: Vec::with_capacity(cursor.size() * size_of::<f32>()),
            cursor,
            finished: false,
        })
    }

    pub fn next(&mut self) -> Result<Option<Window>> {
        if self.finished {
            return Ok(None);
        }
        let remaining = self.cursor.remaining() * size_of::<f32>();
        let received = self
            .input
            .by_ref()
            .take(remaining as u64)
            .read_to_end(&mut self.pcm)?;
        if self.pcm.is_empty() {
            self.finished = true;
            return Ok(None);
        }
        if !received.is_multiple_of(size_of::<f32>()) {
            return Err("Audio decoder returned a partial sample".into());
        }
        assert!(self.cursor.wrote(received / size_of::<f32>()));
        let final_window = self.input.fill_buf()?.is_empty();
        let ownership = self.cursor.ownership(final_window);
        let index = self.cursor.index();
        let pcm = if final_window {
            self.finished = true;
            std::mem::take(&mut self.pcm)
        } else {
            let keep = self.cursor.overlap() * size_of::<f32>();
            let mut next = Vec::with_capacity(self.cursor.size() * size_of::<f32>());
            next.extend_from_slice(&self.pcm[self.pcm.len() - keep..]);
            assert!(self.cursor.advance());
            std::mem::replace(&mut self.pcm, next)
        };
        Ok(Some(Window {
            index,
            pcm,
            ownership,
        }))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    pub schema_version: u32,
    pub complete: bool,
    pub language: String,
    pub duration_seconds: f64,
    pub source_sha256: String,
    pub model_revision: &'static str,
    pub words: Vec<Word>,
}

pub fn model_revision() -> &'static str {
    static REVISION: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
        let lock: serde_json::Value =
            serde_json::from_str(include_str!("../../upstream.lock.json"))
                .expect("repository upstream lock must be JSON");
        lock["revision"]
            .as_str()
            .expect("upstream lock must name a revision")
            .to_owned()
    });
    &REVISION
}

pub fn transcribe(
    audio: &Path,
    files: &ModelFiles,
    language: &str,
    workers: usize,
    max_bytes: u64,
    max_seconds: f64,
) -> Result<Transcript> {
    let languages = languages(language).ok_or("Unsupported language")?;
    if !(1..=8).contains(&workers) {
        return Err("Expected 1 to 8 workers".into());
    }
    let recording = Recording::inspect_with_limits(audio, max_bytes, max_seconds)?;
    let mut decoder = recording.decode(audio)?;
    let (send, receive) = mpsc::sync_channel::<Window>(workers);
    let receive = Arc::new(Mutex::new(receive));

    let (mut parts, duration_seconds) = thread::scope(|scope| -> Result<_> {
        let handles: Vec<_> = (0..workers)
            .map(|_| {
                let receive = Arc::clone(&receive);
                scope.spawn(move || -> Result<_> {
                    let mut model = None;
                    let mut parts = Vec::new();
                    loop {
                        let task = receive
                            .lock()
                            .map_err(|_| "Audiobook worker failed")?
                            .recv();
                        let Ok(window) = task else { break };
                        let model = match &model {
                            Some(model) => model,
                            None => model.insert(files.load(1)?),
                        };
                        let output = recognize(model, &window.pcm, languages)?;
                        let words = owned_words(window.ownership, output.words).collect::<Vec<_>>();
                        parts.push((window.index, words));
                    }
                    Ok(parts)
                })
            })
            .collect();
        drop(receive);

        let producer = (|| -> Result<f64> {
            let mut windows = Windows::new(&mut decoder.stdout, WINDOW_SECONDS, OVERLAP_SECONDS)?;
            let mut duration = 0.0;
            while let Some(window) = windows.next()? {
                duration =
                    window.ownership.start + window.pcm.len() as f64 / PCM_BYTES_PER_SECOND as f64;
                send.send(window).map_err(|_| "Audiobook workers stopped")?;
            }
            decoder.finish()?;
            if duration == 0.0 {
                return Err("No audio decoded".into());
            }
            Ok(duration)
        })();
        drop(send);

        let mut parts = Vec::new();
        for handle in handles {
            parts.extend(handle.join().map_err(|_| "Audiobook worker panicked")??);
        }
        Ok((parts, producer?))
    })?;
    parts.sort_unstable_by_key(|(index, _)| *index);
    Ok(Transcript {
        schema_version: 1,
        complete: true,
        language: language.into(),
        duration_seconds,
        source_sha256: recording.sha256,
        model_revision: model_revision(),
        words: parts.into_iter().flat_map(|(_, words)| words).collect(),
    })
}

pub fn owned_words(ownership: Ownership, words: Vec<Word>) -> impl Iterator<Item = Word> {
    words.into_iter().filter_map(move |mut word| {
        if !ownership.owns(word.start) {
            return None;
        }
        word.start += ownership.start;
        word.end += ownership.start;
        Some(word)
    })
}
