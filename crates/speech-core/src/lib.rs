//! Local speech recognition and audiobook rules shared by native and web adapters.

pub use tinyasr::{
    DEFAULT_BEAM, Event, Files, Models, Options, SAMPLE_RATE, Session, Transcription, Word,
};

pub mod window;
pub use tinyasr::lid;

// API 10 accepts one language per session. In mixed mode, re-evaluate
// at a sustained pause, bounding each detection to TinyLID's 30 s input.
pub fn language_span(pcm: &[f32]) -> usize {
    let rate = SAMPLE_RATE as usize;
    let mut quiet = 0;
    let end = pcm.len().min(rate * 30);
    for (i, sample) in pcm[..end].iter().enumerate() {
        if sample.abs() < 0.003 {
            quiet += 1;
        } else {
            if quiet >= rate / 2 && i - quiet >= rate {
                return i - quiet / 2;
            }
            quiet = 0;
        }
    }
    end
}

/// Public language selections supported by both adapters, in preference order.
pub fn languages(selection: &str) -> Option<&'static [&'static str]> {
    match selection {
        "uk" => Some(&["uk"]),
        "en" => Some(&["en"]),
        "uk,en" => Some(&["uk", "en"]),
        _ => None,
    }
}
