# Local server queue experiment, 2026-12-04

Cvit Speech implements this experiment and has verified it locally. Integration approval remains pending. The [licensing review](LICENSING.md) tracks open issues.

The coordinator, PCM preparation, SQLite records, and standalone workers are implemented in Rust. The Python commands below start them and collect local resource measurements. Existing SQLite queues open with the same `tasks` schema. For new queues, Rust stores source metadata beside the tasks in SQLite and exports a copy as `input.json`.

## Implemented features

- An on-disk SQLite queue and standalone native workers over loopback HTTP.
- One loaded model per process. `Models::set_threads()` sets the number of internal threads. Cargo uses only vendored TinyASR and can build offline.
- One FFmpeg decode to 16 kHz mono float32 PCM. Windows last 60 seconds with 4 seconds of overlap. Each task records a SHA-256, language, beam 4, and a pinned model revision. Merging uses global timestamps and assigns words to windows by their start times.
- Atomic claims, leases and heartbeats, task reassignment after worker loss, rejection of publication with an expired token, and durable accepted results.
- A dedicated page for opting in to browser assistance. The browser claims other chunks, verifies SHA-256, and returns text. The server checks structure, timestamps, and version. Semantic accuracy of client text is outside those checks.

This mode explicitly transfers PCM between the local server and workers. The device-only demo at `tools/serve.py` stays separate. There is no automatic switching or external upload. Input, PCM, the database, and transcripts stay in `.local/queue-lab/` outside the static web root and Git.

The server binds to `127.0.0.1`, checks Host and Origin, disallows CORS, limits JSON and PCM, and does not serve the queue directory. Processes on the same computer can access the local API. It provides no multi-user authorization.

## Shared processing and recovery

The Chrome DevTools MCP tests used separate loopback origins and a public 180-second FLEURS fixture.

- In a shared queue, the browser took two chunks and native-server took two. All four finished in four attempts with no helper errors.
- When the browser tab closed during the first chunk, the test used a 3-second lease. recovery-server reclaimed the first task and completed all four.
- A separate automated test stops the coordinator with one accepted task and one active task. After restart, the accepted result remains and the active task is reassigned. Tests also cover concurrent claims, heartbeats, stale publication and renewal, altered PCM, invalid results, and Host and Origin.

The final verification passed 12 Python tests, including two checks of the original static server, and 13 Node tests. The offline locked native build and static build also passed.

The first browser smoke test found a timestamp field mismatch between the browser engine API and the queue protocol. After fixing the adapter, a shared run on a fresh queue passed. The first failed run is excluded from the successful results.

## Resource detection and automatic selection

The Windows probe identifies physical cores, logical CPUs, and total and available physical RAM. `run` picks the fastest median from matching local calibration that fits the explicit budgets. Calibration must match the CPU, model revision, and language. Without a match, the runner uses a single thread per instance and a conservatively sized pool.

Defaults are a CPU budget of 4, a RAM budget of 1024 MiB, a system reserve of 2048 MiB, and an estimate of 256 MiB per instance. `workers × threads` cannot exceed the CPU budget. This admission policy applies at startup only. OS quotas and adaptation to later load are outside its scope. If available RAM is insufficient or unknown, the runner leaves the saved queue intact and does not start new work.

The logical CPU count does not reflect current availability. In the browser, [`hardwareConcurrency`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/hardwareConcurrency) provides a hint and [`deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) returns a rounded, limited estimate. Neither reports exact free RAM. The helper therefore uses one instance and does not use browser estimates to set the server budget.

Linux and container quotas, Windows Job limits, power draw, heat, and competing workloads remain unverified.

## Reproducing the experiment

Install Rust and Cargo, a linker, Python 3.13+ for fuller CPU detection, Node, and FFmpeg. `cargo fetch --locked` fetches native build dependencies. The build verifies source files and weights against `upstream.lock.json` and bundles license notices.

```powershell
cargo fetch --locked
python tools/build_native.py
python tools/build.py
python tools/queue_lab.py prepare --audio "C:/path/book.opus" --directory .local/queue-lab/private/my-book --seconds 480
python tools/queue_lab.py benchmark --directory .local/queue-lab/private/my-book --repeats 2
```

Preparing a run requires a new, empty queue. Omit `--seconds` to use the full book. Run the coordinator and executor separately to enable optional browser assistance.

```powershell
python tools/queue_lab.py serve --directory .local/queue-lab/private/my-book --port 18766
python tools/queue_executor.py --origin http://127.0.0.1:18766 --executor native-server --threads 1
```

Open `http://127.0.0.1:18766/` and select **Start worker**. Closing the tab leaves the standalone server and executor processes running. The default lease is 30 seconds. To start the coordinator and automatically selected worker pool together, run:

```powershell
python tools/queue_lab.py run --directory .local/queue-lab/private/my-book --calibration .local/reports/queue-benchmark.json --cpu-budget 4 --memory-budget-mib 1024 --reserve-mib 2048
node tools/export_queue_result.mjs --directory .local/queue-lab/private/my-book --chapters "C:/path/chapters.txt"
python -m unittest discover -s tests
npm test
```

Automatic `run` writes a private `result.json`. With standalone workers, the export command can read accepted results directly from SQLite. The [file upload demo](../README.md#local-server-demo) uses the same native workers with a temporary queue.

User ACLs and quotas, semantic trust in browser transcripts, a PostgreSQL adapter, a persistent service manager, and a separate priority queue are outside this experiment. PCM stays on local disk without automatic cleanup.
