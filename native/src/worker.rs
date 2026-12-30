use crate::{
    audiobook::model_revision,
    engine::{MAX_PCM_BYTES, ModelFiles, Result, recognize},
    queue::{Status, Task, TaskResult, sha256},
};
use cvit_speech_core::{DEFAULT_BEAM, languages};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    io::{self, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
use ureq::{Agent, Body};

struct Client {
    origin: String,
    agent: Agent,
}

impl Client {
    fn new(origin: &str) -> Result<Self> {
        let port: u16 = origin
            .strip_prefix("http://127.0.0.1:")
            .ok_or("The queue must use a loopback origin")?
            .parse()?;
        if port == 0 {
            return Err("The queue must have an assigned port".into());
        }
        let agent: Agent = Agent::config_builder()
            .proxy(None)
            .max_redirects(0)
            .timeout_global(Some(Duration::from_secs(15)))
            .build()
            .into();
        Ok(Self {
            origin: format!("http://127.0.0.1:{port}"),
            agent,
        })
    }

    fn post(&self, route: &str, payload: &impl Serialize) -> Result<Body> {
        let response = self
            .agent
            .post(format!("{}{route}", self.origin))
            .send_json(payload)?;
        if response.status() != 200 {
            return Err("Unexpected queue response status".into());
        }
        Ok(response.into_body())
    }

    fn status(&self) -> Result<Status> {
        let response = self
            .agent
            .get(format!("{}/api/status", self.origin))
            .call()?;
        if response.status() != 200 {
            return Err("Unexpected queue response status".into());
        }
        read_json(response.into_body())
    }
}

fn read_json<T: DeserializeOwned>(mut body: Body) -> Result<T> {
    Ok(body.with_config().limit(2 * 1024 * 1024).read_json()?)
}

#[derive(Deserialize)]
struct Claim {
    task: Option<Task>,
}

pub fn run(
    origin: &str,
    executor: &str,
    files: &ModelFiles,
    threads: usize,
    language: &str,
) -> Result<u64> {
    if !(1..=64).contains(&threads) {
        return Err("Threads must be 1..64".into());
    }
    let started = Instant::now();
    let client = Client::new(origin)?;
    let model = files.load(threads)?;
    let expected = languages(language).ok_or("Unsupported language")?;
    println!(
        "{}",
        serde_json::json!({"ready":true,"loadMs":started.elapsed().as_secs_f64()*1000.0,"threads":threads})
    );
    io::stdout().flush()?;
    let mut completed = 0;
    loop {
        let claim: Claim =
            read_json(client.post("/api/claim", &serde_json::json!({"executor":executor}))?)?;
        let Some(task) = claim.task else {
            let status = client.status()?;
            if status.done == status.total {
                return Ok(completed);
            }
            thread::sleep(Duration::from_millis(200));
            continue;
        };
        if task.revision != model_revision()
            || task.beam != DEFAULT_BEAM
            || task.language != language
            || !(1.0..=3600.0).contains(&task.lease_seconds)
        {
            return Err("Task engine configuration mismatch".into());
        }

        let lost = AtomicBool::new(false);
        let published = thread::scope(|scope| -> Result<bool> {
            let (stop, heartbeat) = mpsc::channel::<()>();
            let task = &task;
            let client = &client;
            let lost_lease = &lost;
            let worker = scope.spawn(move || {
                let period = Duration::from_secs_f64(task.lease_seconds / 3.0);
                while heartbeat.recv_timeout(period) == Err(mpsc::RecvTimeoutError::Timeout) {
                    let renewed = client
                        .post("/api/renew", &task.lease)
                        .and_then(read_json::<serde_json::Value>);
                    if renewed.is_err() {
                        lost_lease.store(true, Ordering::Relaxed);
                        return;
                    }
                }
            });

            let result = (|| -> Result<bool> {
                let bytes = client
                    .post("/api/audio", &task.lease)?
                    .with_config()
                    .limit(MAX_PCM_BYTES as u64)
                    .read_to_vec()?;
                if sha256(&bytes) != task.sha256 {
                    return Err("PCM hash mismatch".into());
                }
                let inference = recognize(&model, &bytes, expected)?;
                if lost.load(Ordering::Relaxed) {
                    return Ok(false);
                }
                let result = TaskResult {
                    revision: task.revision.clone(),
                    inference,
                };
                let payload = serde_json::json!({"id":task.lease.id,"token":task.lease.token,"result":result});
                match client
                    .post("/api/complete", &payload)
                    .and_then(read_json::<serde_json::Value>)
                {
                    Ok(_) => Ok(true),
                    Err(error)
                        if matches!(
                            error.downcast_ref::<ureq::Error>(),
                            Some(ureq::Error::StatusCode(409))
                        ) =>
                    {
                        Ok(false)
                    }
                    Err(error) => Err(error),
                }
            })();
            let _ = stop.send(());
            worker.join().map_err(|_| "Queue heartbeat worker failed")?;
            result
        })?;
        completed += u64::from(published);
    }
}
