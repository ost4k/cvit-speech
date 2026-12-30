# Cvit Speech architecture

The application runs TinyASR locally. The Rust core owns shared recognition and audiobook processing rules. Adapters handle audio input, run the core, and return results in their respective environments.

## Shared Cvit structure

The structure follows the standard in [Reader #106](https://github.com/ost4k/reader/issues/106) and the contracts in [Haptics #137](https://github.com/ost4k/reader/issues/137), [Input #138](https://github.com/ost4k/reader/issues/138), and [#143](https://github.com/ost4k/reader/issues/143).

| Area | Cvit Speech | Cvit Haptics and Cvit Input |
| --- | --- | --- |
| Public API | `@cvit/speech/browser` for applications, a Rust library, and a JSON command contract | `@cvit/haptics` for semantic effects, `@cvit/input` for semantic actions |
| Core | `crates/speech-core`, TinyASR types, and timestamp rules | Independent TypeScript cores for effects and actions |
| Adapters | `crates/speech-wasm`, a browser worker and Web Audio in `app/`, and a native executor in `native/` | Browser and hardware adapters for Haptics, input devices and DOM navigation for Input |
| Examples and verification | `examples/browser/` contains both demo interfaces. `tests/` and `docs/QUALIFICATION.md` cover verification and its limits | Adapter example, public contract checks, and a compatibility matrix |
| Versioning and maintenance | Own version, changelog, documentation, and license notices | Separate packages, versions, licenses, and releases |

The public browser facade accepts a local engine through `createEngine`. The demo engine compiles to WASM from pinned sources. Browser APIs handle the microphone, file reads, progress, and worker cancellation. The native adapter calls TinyASR through its Rust library. See the [integration contracts](INTEGRATION.md).

`tools/build.py` stages the browser adapters and examples in a single static directory. `tools/build_native.py` builds a native command for local recordings and the queue. Portable PCM windowing and word-boundary rules live in one Rust module.

Browser mode processes input on the device. The server demo requires explicit selection and runs on loopback. The current task token controls access to PCM in the local queue. Atomic claims and publication guard the result against workers with expired tokens. See the [queue contract](QUEUE-LAB.md).

The [compatibility matrix](QUALIFICATION.md) records tested devices and environments. The [licensing review](LICENSING.md) records conditions for a standalone release and Reader integration.
