# Third-party notices

TinyASR by dkaraush, commit `ded454fb883c967cbb970a866170ada4b7f85fc9`.
Code and model directory (including TinyLID): Apache-2.0 per upstream README and Cargo.toml.
Preserved upstream notices/source: `vendor/tinyasr/README.md`, `vendor/tinyasr/LICENSE`.
Model files are acquired separately into `.local/assets/`; their pinned identity is in `upstream.lock.json`.

Silero VAD v6.3: Copyright (c) 2020-present Silero Team. MIT License.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Source: https://github.com/snakers4/silero-vad/blob/v6.3/LICENSE.
The decompressed TinyASR VAD matches the upstream v6.3 ONNX file byte for byte.
SHA-256: `f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31`.

FLEURS recordings and text: Google FLEURS / FLoRes-101 contributors,
Conneau et al. (2022), CC BY 4.0, https://huggingface.co/datasets/google/fleurs.
License: https://creativecommons.org/licenses/by/4.0/.
WAV conversion and mixed-clip changes, IDs and hashes: `tests/fixtures/human-manifest.json`.

Training-data attribution stated by TinyASR refers to ESPnet YODAS v3;
the dataset revision/license discrepancy is recorded in `docs/LICENSING.md`.
This file is a dev-only inventory, not a declaration that release obligations are complete.

Audiobook decoder bundle: wasm-audio-decoders, Copyright 2021-2026 Ethan Halsall.
ogg-opus-decoder 1.7.5, opus-decoder 0.7.12 and common 9.0.7 declare MIT.
simple-yenc 1.0.4: Copyright 2021-2023 Ethan Halsall, MIT.
codec-parser 2.5.0 declares LGPL-3.0-or-later; this declaration also applies to
its code included in the self-contained decoder bundle.
@eshaz/web-worker 1.2.2 declares Apache-2.0; opus-ml 0.0.3 declares MIT.
The package lock pins the registry archives. The normal bundle's source map identifies the
JavaScript sources included from the installed dependencies. The licence texts and source
revisions are listed in [the license directory](licenses/README.md).

The matching `opus-decoder` wrapper points to libopus revision
`ddbe48383984d56acd9e1ab6a090c54ca6b735a6`. Its BSD-style text and patent-license
references are in `licenses/libopus-COPYING.txt`. The decoder source documents
Emscripten 4.0.7. The original toolchain notice accompanies the browser build.
Verification of the registry build and corresponding-source delivery is recorded in
`docs/LICENSING.md`.

The Rust compiler supplies the standard-library attribution report.
The native build copies licence texts from the Cargo dependency graph selected for the host,
including the `rusqlite` MIT wrapper and the public-domain SQLite engine. The build records
package names, versions, SPDX declarations and source links in `licenses/rust-dependencies.json`.
FFmpeg and FFprobe are external programs installed by the operator. Their applicable licence
depends on the build configuration. See https://ffmpeg.org/legal.html.
