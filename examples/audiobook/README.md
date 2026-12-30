# Optional Ogg Opus demo

From the Speech checkout, run `npm ci --prefix examples/audiobook --ignore-scripts` before the full demo build or audiobook benchmark. This installs the pinned decoder locally. Its bundle includes codec-parser (LGPL-3.0-or-later). See [distribution conditions](../../docs/LICENSING.md) before sharing built demo files.

The browser SDK uses `python tools/build.py --reader-only` and requires no npm installation. The native executor uses external FFmpeg and FFprobe.
