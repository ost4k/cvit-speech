//! Durable local queue. Use the original SQLite schema so existing queues can be reopened.

use crate::{
    audiobook::{Windows, model_revision, owned_words},
    decode::{DecodedAudio, Recording, source_sha256},
    engine::{Inference, MAX_PCM_BYTES, Result, Word, validate_words},
};
use cvit_speech_core::{
    DEFAULT_BEAM, SAMPLE_RATE, languages,
    window::{OVERLAP_SECONDS, Ownership, WINDOW_SECONDS},
};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fmt,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const SCHEMA: &str = "
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY, fingerprint TEXT UNIQUE NOT NULL,
        pcm TEXT NOT NULL, sha TEXT NOT NULL, language TEXT NOT NULL,
        start REAL NOT NULL, duration REAL NOT NULL, lower REAL NOT NULL, upper REAL NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', token TEXT, expires REAL, executor TEXT,
        attempts INTEGER NOT NULL DEFAULT 0, result TEXT);
    CREATE TABLE IF NOT EXISTS preparation (id INTEGER PRIMARY KEY CHECK (id=1), metadata TEXT NOT NULL);";

#[derive(Debug)]
pub struct Conflict;

impl fmt::Display for Conflict {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Lease expired or replaced")
    }
}

impl std::error::Error for Conflict {}

#[derive(Clone)]
pub struct Queue {
    pub directory: PathBuf,
    lease_seconds: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Lease {
    pub id: i64,
    pub token: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    #[serde(flatten)]
    pub lease: Lease,
    pub sha256: String,
    pub duration: f64,
    pub start: f64,
    pub language: String,
    pub revision: String,
    pub beam: usize,
    pub lease_seconds: f64,
}

#[derive(Deserialize, Serialize)]
pub struct TaskResult {
    pub revision: String,
    #[serde(flatten)]
    pub inference: Inference,
}

#[derive(Default, Deserialize, Serialize)]
pub struct Status {
    pub pending: i64,
    pub running: i64,
    pub done: i64,
    pub total: i64,
    pub attempts: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueResult {
    pub words: Vec<Word>,
    pub executors: BTreeMap<String, usize>,
    pub inference_ms: f64,
    pub status: Status,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedInput {
    pub source_sha256: String,
    revision: &'static str,
    pub duration_seconds: f64,
    pub parts: usize,
    pub language: String,
    chunk_seconds: u32,
    overlap_seconds: u32,
    preparation_seconds: f64,
    decoder: &'static str,
}

#[derive(Serialize)]
pub struct ProgressRow {
    id: i64,
    start: f64,
    lower: f64,
    upper: f64,
    state: String,
    worker: Option<String>,
}

impl Queue {
    pub fn open(directory: &Path, lease_seconds: f64) -> Result<Self> {
        if !(1.0..=3600.0).contains(&lease_seconds) {
            return Err("Lease duration must be 1..3600 seconds".into());
        }
        fs::create_dir_all(directory)?;
        let queue = Self {
            directory: directory.canonicalize()?,
            lease_seconds,
        };
        queue.connection()?.execute_batch(SCHEMA)?;
        Ok(queue)
    }

    fn connection(&self) -> Result<Connection> {
        let connection = Connection::open(self.directory.join("queue.sqlite3"))?;
        connection.busy_timeout(Duration::from_secs(10))?;
        Ok(connection)
    }

    pub fn prepare(
        &self,
        audio: &Path,
        seconds: Option<f64>,
        language: &str,
    ) -> Result<PreparedInput> {
        self.prepare_audio(audio, seconds, language, None, source_sha256(audio)?)
    }

    pub fn prepare_recording(
        &self,
        audio: &Path,
        recording: Recording,
        language: &str,
    ) -> Result<PreparedInput> {
        self.prepare_audio(
            audio,
            Some(recording.seconds),
            language,
            Some(recording.container),
            recording.sha256,
        )
    }

    fn prepare_audio(
        &self,
        audio: &Path,
        seconds: Option<f64>,
        language: &str,
        container: Option<&str>,
        source_sha256: String,
    ) -> Result<PreparedInput> {
        if languages(language).is_none()
            || seconds.is_some_and(|value| !value.is_finite() || value <= 0.0)
        {
            return Err("Invalid window or duration".into());
        }
        let started = Instant::now();
        let mut connection = self.connection()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if status(&tx)?.total != 0 || self.directory.join("input.json").exists() {
            return Err("Prepare requires an empty queue directory".into());
        }

        let nonce: String =
            tx.query_row("SELECT lower(hex(randomblob(16)))", [], |row| row.get(0))?;
        let subdirectory = format!("pcm-{nonce}");
        let pcm_dir = self.directory.join(&subdirectory);
        fs::create_dir(&pcm_dir)?;
        let mut staging = Staging {
            pcm_dir: Some(pcm_dir),
        };
        let mut decoder = DecodedAudio::open(audio, container, seconds)?;
        let mut windows = Windows::new(&mut decoder.stdout, WINDOW_SECONDS, OVERLAP_SECONDS)?;
        let mut parts = 0;
        let mut duration_seconds = 0.0;
        while let Some(window) = windows.next()? {
            let filename = format!("part-{:05}.f32", window.index);
            let relative = format!("{subdirectory}/{filename}");
            fs::write(
                staging
                    .pcm_dir
                    .as_ref()
                    .expect("active staging")
                    .join(filename),
                &window.pcm,
            )?;
            insert(
                &tx,
                &relative,
                &window.pcm,
                window.ownership,
                language,
                &source_sha256,
            )?;
            duration_seconds = window.ownership.start + pcm_seconds(&window.pcm);
            parts += 1;
        }
        decoder.finish()?;
        if parts == 0 {
            return Err("No audio decoded".into());
        }

        let metadata = PreparedInput {
            source_sha256,
            revision: model_revision(),
            duration_seconds,
            parts,
            language: language.into(),
            chunk_seconds: WINDOW_SECONDS,
            overlap_seconds: OVERLAP_SECONDS,
            preparation_seconds: started.elapsed().as_secs_f64(),
            decoder: "ffmpeg mono 16kHz f32le; browser Opus decoder comparison is separate",
        };
        let serialized = serde_json::to_string_pretty(&metadata)?;
        tx.execute(
            "INSERT INTO preparation (id,metadata) VALUES (1,?1)",
            [&serialized],
        )?;
        tx.commit()?;
        staging.pcm_dir.take();
        let mut manifest = File::create_new(self.directory.join("input.json"))?;
        writeln!(manifest, "{serialized}")?;
        Ok(metadata)
    }

    pub fn metadata(&self) -> Result<Value> {
        let metadata: Option<String> = self
            .connection()?
            .query_row("SELECT metadata FROM preparation WHERE id=1", [], |row| {
                row.get(0)
            })
            .optional()?;
        match metadata {
            Some(json) => Ok(serde_json::from_str(&json)?),
            None => Ok(serde_json::from_reader(File::open(
                self.directory.join("input.json"),
            )?)?),
        }
    }

    pub fn clone_pending(&self, destination: &Path) -> Result<()> {
        let target = Self::open(destination, self.lease_seconds)?;
        let mut connection = target.connection()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if status(&tx)?.total != 0 || target.directory == self.directory {
            return Err("Clone requires an empty destination queue".into());
        }
        let nonce: String =
            tx.query_row("SELECT lower(hex(randomblob(16)))", [], |row| row.get(0))?;
        let directory = format!("pcm-{nonce}");
        let pcm_dir = target.directory.join(&directory);
        fs::create_dir(&pcm_dir)?;
        let mut staging = Staging {
            pcm_dir: Some(pcm_dir.clone()),
        };
        let source = self.connection()?;
        let mut statement = source.prepare("SELECT id,fingerprint,pcm,sha,language,start,duration,lower,upper FROM tasks ORDER BY id")?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            let raw = self.verified_pcm(&row.get::<_, String>(2)?, &row.get::<_, String>(3)?)?;
            let filename = format!("part-{id:05}.f32");
            fs::write(pcm_dir.join(&filename), raw)?;
            tx.execute("INSERT INTO tasks (id,fingerprint,pcm,sha,language,start,duration,lower,upper) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                params![id, row.get::<_, String>(1)?, format!("{directory}/{filename}"), row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?, row.get::<_, f64>(5)?, row.get::<_, f64>(6)?, row.get::<_, f64>(7)?, row.get::<_, f64>(8)?])?;
        }
        tx.commit()?;
        staging.pcm_dir.take();
        Ok(())
    }

    pub fn claim(&self, executor: &str) -> Result<Option<Task>> {
        if executor.is_empty() || executor.chars().count() > 80 {
            return Err("Invalid executor".into());
        }
        let mut connection = self.connection()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = now()?;
        let row = tx
            .query_row(
                "SELECT id,sha,duration,start,language FROM tasks
             WHERE state='pending' OR (state='running' AND expires<=?1) ORDER BY id LIMIT 1",
                [now],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .optional()?;
        let Some((id, sha256, duration, start, language)) = row else {
            return Ok(None);
        };
        let token: String =
            tx.query_row("SELECT lower(hex(randomblob(16)))", [], |row| row.get(0))?;
        tx.execute("UPDATE tasks SET state='running',token=?1,expires=?2,executor=?3,attempts=attempts+1 WHERE id=?4",
            params![token, now + self.lease_seconds, executor, id])?;
        tx.commit()?;
        Ok(Some(Task {
            lease: Lease { id, token },
            sha256,
            duration,
            start,
            language,
            revision: model_revision().into(),
            beam: DEFAULT_BEAM,
            lease_seconds: self.lease_seconds,
        }))
    }

    pub fn audio(&self, lease: &Lease) -> Result<Vec<u8>> {
        let connection = self.connection()?;
        let (pcm, sha): (String, String) = checked_lease(&connection, lease, now()?, |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
        self.verified_pcm(&pcm, &sha)
    }

    fn verified_pcm(&self, pcm: &str, sha: &str) -> Result<Vec<u8>> {
        let path = self.directory.join(pcm).canonicalize()?;
        if !path.starts_with(&self.directory) {
            return Err("PCM outside queue".into());
        }
        let bytes = read_pcm(&path)?;
        if sha256(&bytes) != sha {
            return Err("PCM integrity failure".into());
        }
        Ok(bytes)
    }

    pub fn renew(&self, lease: &Lease) -> Result<()> {
        let mut connection = self.connection()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = now()?;
        checked_lease(&tx, lease, now, |_| Ok(()))?;
        tx.execute(
            "UPDATE tasks SET expires=?1 WHERE id=?2",
            params![now + self.lease_seconds, lease.id],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn complete(&self, lease: &Lease, raw: &Value) -> Result<()> {
        let mut connection = self.connection()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let duration = checked_lease(&tx, lease, now()?, |row| row.get(2))?;
        let clean = validate_result(raw, duration)?;
        // Keep the final lease check inside the same write transaction as publication.
        let changed = tx.execute(
            "UPDATE tasks SET state='done',result=?1,token=NULL,expires=NULL
                                  WHERE id=?2 AND state='running' AND token=?3 AND expires>?4",
            params![
                serde_json::to_string(&clean)?,
                lease.id,
                lease.token,
                now()?
            ],
        )?;
        if changed != 1 {
            return Err(Conflict.into());
        }
        tx.commit()?;
        Ok(())
    }

    pub fn status(&self) -> Result<Status> {
        status(&self.connection()?)
    }

    pub fn progress(&self, input: &PreparedInput, workers: usize) -> Result<Value> {
        let connection = self.connection()?;
        let mut statement = connection
            .prepare("SELECT id,start,lower,upper,state,executor FROM tasks ORDER BY id")?;
        let rows = statement
            .query_map([], |row| {
                Ok(ProgressRow {
                    id: row.get(0)?,
                    start: row.get(1)?,
                    lower: row.get(2)?,
                    upper: row.get(3)?,
                    state: row.get(4)?,
                    worker: row.get(5)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let done = rows.iter().filter(|row| row.state == "done").count();
        let processed_seconds = rows
            .iter()
            .filter(|row| row.state == "done")
            .map(|row| row.upper - row.lower)
            .sum::<f64>();
        Ok(
            serde_json::json!({"phase":"running", "rows":rows, "total":input.parts, "done":done,
            "workers":workers, "durationSeconds":input.duration_seconds, "processedSeconds":processed_seconds}),
        )
    }

    pub fn result(&self) -> Result<QueueResult> {
        let mut connection = self.connection()?;
        let tx = connection.transaction()?;
        let mut words = Vec::new();
        let mut executors = BTreeMap::new();
        let mut inference_ms = 0.0;
        let mut statement = tx.prepare("SELECT start,lower,upper,executor,result FROM tasks WHERE state='done' ORDER BY start,id")?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let ownership = Ownership {
                start: row.get(0)?,
                lower: row.get(1)?,
                upper: row.get(2)?,
            };
            *executors.entry(row.get(3)?).or_default() += 1;
            let payload: String = row.get(4)?;
            let result: TaskResult = serde_json::from_str(&payload)?;
            inference_ms += result.inference.inference_ms;
            words.extend(owned_words(ownership, result.inference.words));
        }
        Ok(QueueResult {
            words,
            executors,
            inference_ms,
            status: status(&tx)?,
        })
    }
}

struct Staging {
    pcm_dir: Option<PathBuf>,
}

impl Drop for Staging {
    fn drop(&mut self) {
        if let Some(directory) = &self.pcm_dir {
            let _ = fs::remove_dir_all(directory);
        }
    }
}

fn pcm_seconds(raw: &[u8]) -> f64 {
    raw.len() as f64 / (f64::from(SAMPLE_RATE) * 4.0)
}

fn insert(
    connection: &Connection,
    relative: &str,
    raw: &[u8],
    ownership: Ownership,
    language: &str,
    source: &str,
) -> Result<()> {
    let duration = pcm_seconds(raw);
    let Ownership {
        start,
        lower,
        upper,
    } = ownership;
    let sha = sha256(raw);
    let identity = serde_json::to_vec(&(
        source,
        &sha,
        model_revision(),
        language,
        DEFAULT_BEAM,
        start,
        lower,
        upper,
    ))?;
    connection.execute(
        "INSERT INTO tasks (fingerprint,pcm,sha,language,start,duration,lower,upper) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
        params![sha256(&identity), relative, sha, language, start, duration, lower, upper],
    )?;
    Ok(())
}

fn now() -> Result<f64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs_f64())
}

fn checked_lease<T>(
    connection: &Connection,
    lease: &Lease,
    at: f64,
    map: impl FnOnce(&Row<'_>) -> rusqlite::Result<T>,
) -> Result<T> {
    Ok(connection.query_row("SELECT pcm,sha,duration FROM tasks WHERE id=?1 AND state='running' AND token=?2 AND expires>?3",
        params![lease.id, lease.token, at], map).optional()?.ok_or(Conflict)?)
}

fn status(connection: &Connection) -> Result<Status> {
    Ok(connection.query_row(
        "SELECT count(*) FILTER (WHERE state='pending'), count(*) FILTER (WHERE state='running'),
        count(*) FILTER (WHERE state='done'), count(*), coalesce(sum(attempts),0) FROM tasks",
        [],
        |row| {
            Ok(Status {
                pending: row.get(0)?,
                running: row.get(1)?,
                done: row.get(2)?,
                total: row.get(3)?,
                attempts: row.get(4)?,
            })
        },
    )?)
}

fn validate_result(raw: &Value, duration: f64) -> Result<TaskResult> {
    if raw["revision"].as_str() != Some(model_revision()) {
        return Err("Model revision mismatch".into());
    }
    let inference_ms = raw["inferenceMs"]
        .as_f64()
        .filter(|value| value.is_finite() && *value >= 0.0)
        .ok_or("Invalid inference timing")?;
    let entries = raw["words"]
        .as_array()
        .filter(|words| words.len() as f64 <= duration * 30.0 + 100.0)
        .ok_or("Invalid words")?;
    let mut words = Vec::with_capacity(entries.len());
    for entry in entries {
        let text = entry["text"].as_str().ok_or("Invalid word text")?;
        let start = entry["start"].as_f64().ok_or("Invalid start time")?;
        let end = entry["end"].as_f64().ok_or("Invalid end time")?;
        words.push(Word {
            text: text.into(),
            start,
            end,
            join: entry["join"].as_bool() == Some(true),
        });
    }
    validate_words(&words, duration)?;
    Ok(TaskResult {
        revision: model_revision().into(),
        inference: Inference {
            inference_ms,
            words,
        },
    })
}

fn read_pcm(path: &Path) -> Result<Vec<u8>> {
    let file = File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err("PCM must be a regular file".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_PCM_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.is_empty() || bytes.len() > MAX_PCM_BYTES || !bytes.len().is_multiple_of(4) {
        return Err("Invalid PCM size".into());
    }
    Ok(bytes)
}

pub fn sha256(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
