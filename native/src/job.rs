//! Native audiobook pipeline for the loopback upload demo, including progress and admission.

use crate::{
    audiobook::{Transcript, model_revision},
    decode::Recording,
    engine::{ModelFiles, Result, recognize},
    queue::{Queue, TaskResult},
};
use cvit_speech_core::languages;
use serde_json::Value;
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};

pub fn transcribe(
    audio: &Path,
    scratch: &Path,
    files: &ModelFiles,
    language: &str,
    effort: &str,
    slots: usize,
    mut report: impl FnMut(Value) -> Result<()>,
) -> Result<Transcript> {
    let langs = languages(language).ok_or("Unsupported language")?;
    if !(1..=8).contains(&slots) {
        return Err("Expected 1 to 8 workers".into());
    }
    let limit = match effort {
        "eco" => 1,
        "auto" => 4,
        "max" => 8,
        _ => return Err("Unsupported worker mode".into()),
    }
    .min(slots);
    let recording = Recording::inspect(audio)?;
    let queue = Queue::open(&scratch.join("queue"), 300.0)?;
    let input = queue.prepare_recording(audio, recording, language)?;
    let limit = limit.min(input.parts);
    let (sender, receiver) = mpsc::channel::<Result<()>>();
    let stop = AtomicBool::new(false);
    let stop_workers = &stop;
    let queue_ref = &queue;

    thread::scope(|scope| -> Result<()> {
        let start_worker = |number| {
            let sender = sender.clone();
            scope.spawn(move || {
                let label = format!("Worker {number}");
                let work = (|| -> Result<()> {
                    let model = files.load(1)?;
                    while !stop_workers.load(Ordering::Relaxed) {
                        let Some(task) = queue_ref.claim(&label)? else {
                            break;
                        };
                        let pcm = queue_ref.audio(&task.lease)?;
                        let inference = recognize(&model, &pcm, langs)?;
                        let result = TaskResult {
                            revision: task.revision,
                            inference,
                        };
                        queue_ref.complete(&task.lease, &serde_json::to_value(result)?)?;
                        let _ = sender.send(Ok(()));
                    }
                    Ok(())
                })();
                if let Err(error) = work {
                    let _ = sender.send(Err(error));
                }
            })
        };
        let initial = if effort == "max" { limit.min(2) } else { limit };
        let mut workers: Vec<_> = (1..=initial).map(start_worker).collect();
        let outcome = (|| -> Result<()> {
            report(queue.progress(&input, workers.len())?)?;
            loop {
                match receiver.recv_timeout(Duration::from_millis(250)) {
                    Ok(event) => {
                        event?;
                        let status = queue.status()?;
                        if effort == "max"
                            && workers.len() < limit
                            && status.pending != 0
                            && memory_for_worker()
                        {
                            workers.push(start_worker(workers.len() + 1));
                        }
                        report(queue.progress(&input, workers.len())?)?;
                        if status.done == status.total {
                            return Ok(());
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout)
                        if workers.iter().all(|worker| worker.is_finished()) =>
                    {
                        return Err("Audiobook processing ended with unfinished windows".into());
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        report(queue.progress(&input, workers.len())?)?
                    }
                    Err(error) => return Err(error.into()),
                }
            }
        })();
        stop.store(true, Ordering::Relaxed);
        outcome
    })?;
    let result = queue.result()?;
    Ok(Transcript {
        schema_version: 1,
        complete: true,
        language: input.language,
        duration_seconds: input.duration_seconds,
        source_sha256: input.source_sha256,
        model_revision: model_revision(),
        words: result.words,
    })
}

fn memory_for_worker() -> bool {
    let mut host = sysinfo::System::new();
    host.refresh_memory();
    host.available_memory() >= (2048 + 256) * 1024 * 1024
}
