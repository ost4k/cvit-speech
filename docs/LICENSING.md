# Cvit Speech licensing review

Cvit Speech source is licensed under Apache-2.0. This change covers the project-owned Rust and JavaScript code. Third-party terms remain in effect. Reader integrates the private combined browser build. Public distribution is a separate decision.

## Reviewed artifacts

| Artifact | Evidence | Finding for this demo |
| --- | --- | --- |
| TinyASR inference code and WASM | `dkaraush/tinyasr` commit `ded454fb883c967cbb970a866170ada4b7f85fc9`, Cargo.toml, README, and LICENSE. Sources in `vendor/tinyasr` | Upstream declares Apache-2.0. Preserve the license, attribution and any applicable NOTICE. Mark changes to upstream files. |
| `en-ru-uk.tzf.gz` | Same commit, 33,400,935 bytes, Git identity in the lock file, and SHA-256 in `app/model-manifest.mjs` | The pinned upstream README explicitly includes the model files under Apache-2.0. |
| `tinylid.bin.gz` | Pinned upstream model, 3,878,012 bytes, verified against the lock and browser manifest | Apache-2.0. Used for mixed-language detection. |
| `silero_vad.onnx.gz` | The decompressed 2,204,103 bytes match the [Silero VAD v6.3 export](https://github.com/snakers4/silero-vad/blob/63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01/src/silero_vad/data/silero_vad.onnx), SHA-256 `f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31` | TinyASR declares Apache-2.0 for the model directory. The exact upstream MIT notice for this export is retained. |
| Rust dependencies | `Cargo.lock`, registry metadata, and original texts from package archives. `rust-toolchain.toml` pins Rust 1.91.1 | WASM depends on the local core and TinyASR. The native build adds SQLite, HTTP, serialization, hashing, and system metrics. Builds include Rust standard library attribution. The native build adds an inventory and license texts for the Cargo resolution on the current platform. |
| FFmpeg and FFprobe | External executables on PATH. Local FFmpeg 9.1 was built with `--enable-gpl --enable-version3` | Cvit Speech runs local executables in separate processes. Review the license and corresponding source for the specific FFmpeg build before bundling it. [FFmpeg License](https://ffmpeg.org/legal.html) |
| JavaScript runtime | Project ES modules, browser Web APIs, TinyASR WASM, and pinned ogg-opus-decoder 1.7.5 for audiobooks | The full npm dependency graph is in examples/audiobook/package-lock.json and the bundle SHA-256 is in decoder.lock.json. codec-parser is LGPL-3.0-or-later. Other packages are listed below. The demo excludes ONNX Runtime, Transformers.js, and the private design system. |
| Local tools | Python standard library and Node built-ins | The browser demo excludes the tools and their runtime distributions. |
| Browser verification | Previously installed Chrome DevTools MCP and Obscura 0.2.7 MCP | Both were used as external tools. The application excludes their browsers and MCP tools. Obscura upstream declares Apache-2.0. |
| Public WAV files | Google FLEURS dataset card, CC BY 4.0, and `tests/fixtures/human-manifest.json` | Two validation samples with attribution, source, SHA, and transformation details. The mixed sample joins the two recordings. |
| Diagnostic synthesis | Existing eSpeak NG 1.52.0, upstream GPL-3.0-or-later | The synthesizer is excluded. The synthetic recordings do not establish model accuracy. |

## Open conditions before publication

1. The TinyASR README cites YODAS v3 and CC BY 3.0. On the review date, `espnet/yodas3` redirected to YODAS 3.1 with `license: cc-by-4.0`. The training data edition used for these weights is still unknown. Obtain the exact training data snapshot, attribution for each source, confirmation of rights, and a description of the training and export pipeline from the rights holder.
2. Verify the shipped WASM and model hashes against the selected revision and include the license texts and third-party notices. Historical builds retain their original license records.
3. Review each distribution separately, including the decoder obligations below when the audiobook bundle is included.

## Browser decoder dependencies

The declared licenses were checked for the exact npm packages `ogg-opus-decoder 1.7.5` (MIT), `opus-decoder 0.7.12` (MIT), `@wasm-audio-decoders/common 9.0.7` (MIT), `codec-parser 2.5.0` (LGPL-3.0-or-later), `simple-yenc 1.0.4` (MIT), `@eshaz/web-worker 1.2.2` (Apache-2.0), and `@wasm-audio-decoders/opus-ml 0.0.3` (MIT).

The application serves only the normal-quality, self-contained bundle of 117,566 bytes. ML enhancement is off, and the separate 4 MB enhancement bundle is neither copied nor loaded. Embedded libopus has its own BSD notices and patent terms.

The review compared 37 dependency files in the published bundle's source map with installed package archives. Embedded `EmscriptenWasm.js` matches `opus-decoder` 0.7.12 and the source at upstream commit `c9ff316…`. That commit points to libopus `ddbe483…`. Its `COPYING` text is retained.

The registry's `ogg-opus-decoder.min.js` differs in its bytes from the file at the declared Git revision `d2abc8e…`. Upstream describes a build using Emscripten 4.0.7, and that version's license is included. Before release, confirm the registry build's compiler, reproduce the build, and determine how to provide source and allow replacement of the LGPL parser under the chosen packaging.

`npm ci --ignore-scripts` installs the archives pinned in `examples/audiobook/package-lock.json`. The build separately checks the file against the SHA-256 in `decoder.lock.json`. See the [license inventory](../licenses/README.md) for the texts included in builds.

Decoder references include the [npm bundle version](https://registry.npmjs.org/ogg-opus-decoder/1.7.5), [`opus-decoder` 0.7.12 source](https://github.com/eshaz/wasm-audio-decoders/tree/c9ff316db7f21fe95b0e89b308d0720fde6fecd2/src/opus-decoder), [codec-parser](https://github.com/eshaz/codec-parser), and [libopus COPYING](https://github.com/xiph/opus/blob/ddbe48383984d56acd9e1ab6a090c54ca6b735a6/COPYING).

## Alternative ASR model

[Whisper upstream](https://github.com/openai/whisper#license) declares MIT for code and weights. [Transformers.js](https://github.com/huggingface/transformers.js/blob/main/LICENSE) uses Apache-2.0. If further training data provenance review is needed, this combination is a candidate for separate comparison. ONNX conversion provenance, the specific weights, ONNX Runtime, and the full transitive dependency graph remain unverified. The demo does not include or benchmark this option.

## Sources

- [Pinned TinyASR README](https://github.com/dkaraush/tinyasr/blob/ded454fb883c967cbb970a866170ada4b7f85fc9/README.md), [Cargo.toml](https://github.com/dkaraush/tinyasr/blob/ded454fb883c967cbb970a866170ada4b7f85fc9/Cargo.toml), [Apache-2.0 text](../vendor/tinyasr/LICENSE).
- [Silero v6.3 MIT notice](https://github.com/snakers4/silero-vad/blob/v6.3/LICENSE).
- [Redirected YODAS 3.1 card](https://huggingface.co/datasets/espnet/yodas3.1).
- [FLEURS card](https://huggingface.co/datasets/google/fleurs), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- [Obscura license](https://github.com/h4ckf0r0day/obscura#license), [eSpeak NG license](https://github.com/espeak-ng/espeak-ng/blob/master/COPYING).

The SDK archive excludes the demo decoder, FFmpeg, and model weights. The separate weights archive remains subject to the training-data review above. Check the release digests before redistribution.
