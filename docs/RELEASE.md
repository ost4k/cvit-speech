# Local release preparation

Use the Rust toolchain in rust-toolchain.toml and Python 3.11 or newer. With the locked dependencies fetched and verified assets available, run `python tools/build.py --reader-only`. From a clean, committed checkout run `python tools/package_release.py`. This stages a fresh source export under .local/tmp, rebuilds the SDK offline using only the three pinned model inputs and the Rust toolchain, and compares its contents with the local build. No npm packages or private Reader checkout are needed.

The output directory under .local/artifacts contains the source ZIP (including native executor sources), browser SDK, separate compressed models and SHA256SUMS. Check the hashes before extracting the SDK and matching models into one directory. Serve over HTTPS with gzip assets unchanged. Use the combined cvit-speech-reader.zip only for the integration build.

The browser archive contains the minimal microphone example in
`dictation.html` and `dictation.mjs`. Run it on HTTPS or localhost after
supplying the matching model files. The private combined package and the
public SDK use the same worker modules.

The public ZIP includes a publishable package.json and the optional streaming adapter. Extract only this ZIP into a fresh directory, run `npm pack --ignore-scripts`, verify the tarball inventory and test it in a clean consumer. Publish the verified tarball with `npm publish <tarball> --access public`. The source project and combined Reader archive remain private npm packages.

No registry upload or release creation occurs during the build. The SDK excludes the demo decoder, FFmpeg and the weights. Keep the model archive separate pending the training-data attribution review in LICENSING.md. For native use follow INTEGRATION.md and provide FFmpeg and FFprobe separately.
