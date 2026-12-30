mod audiobook;
mod decode;
mod engine;
mod http;
mod job;
mod queue;
mod worker;

use engine::{MAX_PCM_BYTES, ModelFiles, Result, recognize};
use serde_json::json;
use std::{
    collections::BTreeMap,
    env,
    ffi::OsString,
    fs::File,
    io::{self, BufRead, Read, Write},
    path::Path,
    process::ExitCode,
    time::Instant,
};

fn main() -> ExitCode {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let result = match args.first().and_then(|arg| arg.to_str()) {
        Some("transcribe") => transcribe(&args[1..]),
        Some("transcribe-progress") => transcribe_progress(&args[1..]),
        Some("queue-serve") => queue_serve(&args[1..]),
        Some("queue-prepare") => queue_prepare(&args[1..]),
        Some("queue-input") => queue_input(&args[1..]),
        Some("queue-status") => queue_status(&args[1..]),
        Some("queue-clone") => queue_clone(&args[1..]),
        Some("queue-worker") => queue_worker(&args[1..]),
        Some("queue-result") => queue_result(&args[1..]),
        _ => execute(&args),
    };
    if let Err(error) = result {
        eprintln!("Cvit Speech: {error}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn transcribe(args: &[OsString]) -> Result<()> {
    let mut keys = vec!["--audio", "--scratch-dir", "--language", "--workers"];
    for key in ["--max-bytes", "--max-seconds"] {
        if args.iter().step_by(2).any(|arg| arg == key) {
            keys.push(key);
        }
    }
    let options = options(args, &keys)?;
    let limit = |key: &str| options.get(key).map(|v| v.to_string_lossy());
    if !Path::new(options["--scratch-dir"]).is_dir() {
        return Err("Scratch directory must exist".into());
    }
    let result = audiobook::transcribe(
        Path::new(options["--audio"]),
        &default_models()?,
        options["--language"].to_str().ok_or("Invalid language")?,
        integer(options["--workers"])?,
        limit("--max-bytes")
            .map(|s| s.parse())
            .transpose()?
            .unwrap_or(decode::MAX_BYTES),
        limit("--max-seconds")
            .map(|s| s.parse())
            .transpose()?
            .unwrap_or(decode::MAX_SECONDS),
    )?;
    output(&result)
}

fn default_models() -> Result<ModelFiles> {
    let executable = env::current_exe()?;
    // Packaged weights are adjacent to the binary. The local build also creates
    // verified weights above Cargo's target/release directory.
    let parent = executable.parent().ok_or("Missing model directory")?;
    let directory = if parent.join("en-ru-uk.tzf").is_file() {
        parent
    } else {
        parent.ancestors().nth(2).ok_or("Missing model directory")?
    };
    ModelFiles::read(
        &directory.join("en-ru-uk.tzf"),
        &directory.join("silero_vad.onnx"),
    )
}

fn transcribe_progress(args: &[OsString]) -> Result<()> {
    let values = options(
        args,
        &[
            "--audio",
            "--scratch-dir",
            "--language",
            "--effort",
            "--workers",
        ],
    )?;
    let scratch = Path::new(values["--scratch-dir"]);
    if !scratch.is_dir() {
        return Err("Scratch directory must exist".into());
    }
    let result = job::transcribe(
        Path::new(values["--audio"]),
        scratch,
        &default_models()?,
        values["--language"].to_str().ok_or("Invalid language")?,
        values["--effort"].to_str().ok_or("Invalid effort")?,
        integer(values["--workers"])?,
        |progress| output(&json!({"progress":progress})),
    );
    match result {
        Ok(result) => output(&json!({"result":result})),
        Err(error) => {
            if let Some(media) = error.downcast_ref::<decode::MediaError>() {
                output(&json!({"error":media.code()}))?;
            }
            Err(error)
        }
    }
}

fn output(value: &impl serde::Serialize) -> Result<()> {
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(&mut stdout, value)?;
    stdout.write_all(b"\n")?;
    stdout.flush()?;
    Ok(())
}

fn queue_serve(args: &[OsString]) -> Result<()> {
    let values = options(
        args,
        &["--directory", "--port", "--static-dir", "--lease-seconds"],
    )?;
    let port: u16 = integer(values["--port"])?.try_into()?;
    let lease_seconds = values["--lease-seconds"]
        .to_str()
        .ok_or("Invalid lease duration")?
        .parse()?;
    let queue = queue::Queue::open(Path::new(values["--directory"]), lease_seconds)?;
    http::serve(queue, Path::new(values["--static-dir"]), port)
}

fn queue_prepare(args: &[OsString]) -> Result<()> {
    let values = options(args, &["--audio", "--directory", "--seconds", "--language"])?;
    let seconds = match values["--seconds"].to_str().ok_or("Invalid duration")? {
        "all" => None,
        seconds => Some(seconds.parse()?),
    };
    let queue = queue::Queue::open(Path::new(values["--directory"]), 30.0)?;
    let metadata = queue.prepare(
        Path::new(values["--audio"]),
        seconds,
        values["--language"].to_str().ok_or("Invalid language")?,
    )?;
    output(&metadata)
}

fn queue_worker(args: &[OsString]) -> Result<()> {
    let values = options(args, &["--origin", "--executor", "--threads", "--language"])?;
    let completed = worker::run(
        values["--origin"].to_str().ok_or("Invalid origin")?,
        values["--executor"].to_str().ok_or("Invalid executor")?,
        &default_models()?,
        integer(values["--threads"])?,
        values["--language"].to_str().ok_or("Invalid language")?,
    )?;
    output(&json!({"completed":completed}))
}

fn queue_result(args: &[OsString]) -> Result<()> {
    let values = options(args, &["--directory"])?;
    let queue = queue::Queue::open(Path::new(values["--directory"]), 30.0)?;
    output(&queue.result()?)
}

fn queue_input(args: &[OsString]) -> Result<()> {
    let values = options(args, &["--directory"])?;
    let queue = queue::Queue::open(Path::new(values["--directory"]), 30.0)?;
    output(&queue.metadata()?)
}

fn queue_status(args: &[OsString]) -> Result<()> {
    let values = options(args, &["--directory"])?;
    let queue = queue::Queue::open(Path::new(values["--directory"]), 30.0)?;
    output(&queue.status()?)
}

fn queue_clone(args: &[OsString]) -> Result<()> {
    let values = options(args, &["--directory", "--destination"])?;
    let queue = queue::Queue::open(Path::new(values["--directory"]), 30.0)?;
    queue.clone_pending(Path::new(values["--destination"]))
}

fn options<'a>(args: &'a [OsString], expected: &[&str]) -> Result<BTreeMap<&'a str, &'a OsString>> {
    if args.len() != expected.len() * 2 {
        return Err(format!("Expected {}", expected.join(" ")).into());
    }
    let mut values = BTreeMap::new();
    for pair in args.as_chunks::<2>().0 {
        let key = pair[0].to_str().ok_or("Invalid option")?;
        if !expected.contains(&key) || values.insert(key, &pair[1]).is_some() {
            return Err("Unknown or duplicate option".into());
        }
    }
    Ok(values)
}

fn integer(value: &OsString) -> Result<usize> {
    Ok(value.to_str().ok_or("Expected an integer")?.parse()?)
}

fn execute(args: &[OsString]) -> Result<()> {
    let [asr, vad, threads, selection] = args else {
        return Err("Expected ASR VAD THREADS LANGUAGES or the transcribe command".into());
    };
    let started = Instant::now();
    let threads = integer(threads)?;
    if !(1..=64).contains(&threads) {
        return Err("Threads must be 1..64".into());
    }
    let languages: Vec<_> = selection
        .to_str()
        .ok_or("Invalid language")?
        .split(',')
        .collect();
    if languages
        .iter()
        .any(|language| !["uk", "en"].contains(language))
    {
        return Err("Unsupported languages".into());
    }
    let model = ModelFiles::read(Path::new(asr), Path::new(vad))?.load(threads)?;
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(
        &mut stdout,
        &json!({
            "ready": true,
            "loadMs": started.elapsed().as_secs_f64() * 1000.0,
            "threads": threads,
            "availableParallelism": std::thread::available_parallelism().map_or(1, |count| count.get()),
        }),
    )?;
    stdout.write_all(b"\n")?;
    stdout.flush()?;
    for line in io::stdin().lock().lines() {
        let mut raw = Vec::new();
        File::open(line?)?
            .take(MAX_PCM_BYTES as u64 + 1)
            .read_to_end(&mut raw)?;
        let output = recognize(&model, &raw, &languages)?;
        serde_json::to_writer(&mut stdout, &output)?;
        stdout.write_all(b"\n")?;
        stdout.flush()?;
    }
    Ok(())
}
