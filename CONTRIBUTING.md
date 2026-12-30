# Contributing to Cvit Speech

Follow the [README](README.md) to build the local demo. Use the public recordings in `tests/fixtures/` for testing. See the [examples](examples/README.md) and [integration contracts](docs/INTEGRATION.md) for API usage.

Before changing the core or an adapter, test the affected browser and native paths. For timestamps, check window boundaries and the final chunk. For the queue, check recovery after interruption and rejection of expired tokens. Record the browser, operating system, and device you tested when a change affects compatibility.

Pin the version of new dependencies and record the source of test recordings. Include the license terms and required attribution in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Follow [SECURITY.md](SECURITY.md) for security reports.
