# Component license texts

| Component | Evidence for the included notice |
| --- | --- |
| TinyASR and model distribution | [Pinned upstream Apache-2.0 text](../vendor/tinyasr/LICENSE) and [upstream model declaration](../vendor/tinyasr/README.md) |
| Silero VAD | [v6.3 MIT text](Silero-VAD-v6.3-MIT.txt) and [upstream ONNX export](https://github.com/snakers4/silero-vad/blob/v6.3/src/silero_vad/data/silero_vad.onnx) |
| `ogg-opus-decoder` 1.7.5, `opus-decoder` 0.7.12, `@wasm-audio-decoders/common` 9.0.7 | [MIT text with the bundle’s copyright notice](wasm-audio-decoders-MIT.txt), from the package declarations and the `decoder.lock.json` bundle header |
| `codec-parser` 2.5.0 | [LGPL text from the registry archive](codec-parser-LGPL-3.0.txt), together with the [GPL text](GPL-3.0.txt) referenced there |
| `@eshaz/web-worker` 1.2.2 | [Apache-2.0 text from the registry archive](eshaz-web-worker-Apache-2.0.txt) |
| `simple-yenc` 1.0.4 | [MIT text from the registry archive](simple-yenc-MIT.txt) |
| libopus | [COPYING from the referenced Git submodule revision](libopus-COPYING.txt) and [the source at that revision](https://github.com/xiph/opus/tree/ddbe48383984d56acd9e1ab6a090c54ca6b735a6) |
| webpack runtime in the bundle’s source map | [MIT text for the upstream lockfile version 5.109.2](webpack-MIT.txt) |
| Emscripten | [License for 4.0.7](Emscripten-4.0.7-LICENSE.txt), the [version documented by the decoder source](https://github.com/eshaz/wasm-audio-decoders/blob/c9ff316db7f21fe95b0e89b308d0720fde6fecd2/README.md) |
| FLEURS examples | [CC BY 4.0](FLEURS-CC-BY-4.0.txt), [source recordings and attribution](../tests/fixtures/human-manifest.json) |
| Rust 1.91.1 | [Copyright guide](rust-1.91.1-COPYRIGHT.txt), [MIT](rust-1.91.1-LICENSE-MIT.txt), [Apache-2.0](rust-1.91.1-LICENSE-APACHE.txt) and `Rust-stdlib-COPYRIGHT.html`, copied from the selected toolchain by the build |
| SQLite | [Public-domain notice for the bundled amalgamation](SQLite-Public-Domain.txt) |

The native build writes the host’s resolved Cargo inventory to `licenses/rust-dependencies.json` inside the artifact and copies the original crate notices alongside it. The registry declares `@wasm-audio-decoders/opus-ml` 0.0.3 as MIT. Its enhancement module is absent from the distributed normal-quality bundle. See [the audit and publication review](../docs/LICENSING.md).
