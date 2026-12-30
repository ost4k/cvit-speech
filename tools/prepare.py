"""Fetch the pinned public upstream, verifying Git blob identity and byte bounds."""

import argparse
import hashlib
import json
from pathlib import Path
import urllib.request

ROOT = Path(__file__).resolve().parents[1]


def verify(data, entry):
    if len(data) != entry["bytes"]:
        raise ValueError(f"Unexpected size: {entry['path']}")
    header = f"blob {len(data)}\0".encode()
    if hashlib.sha1(header + data).hexdigest() != entry["gitBlob"]:
        raise ValueError(f"Integrity failure: {entry['path']}")


def destination(entry):
    if entry["kind"] == "source":
        return ROOT / "vendor/tinyasr" / entry["path"]
    return ROOT / ".local/assets" / Path(entry["path"]).name


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--models", action="store_true", help="Explicitly acquire the 33.4 MB ASR and 1.94 MB VAD weights plus 3.88 MB language detector")
    parser.add_argument("--reference-wasm", action="store_true", help="Acquire the upstream WASM for historical comparison")
    parser.add_argument("--verify", action="store_true", help="Verify existing files only; no network")
    args = parser.parse_args()
    lock = json.loads((ROOT / "upstream.lock.json").read_text())
    manifest = {"revision": lock["revision"], "license": lock["license"], "files": {}}
    for entry in lock["files"]:
        if entry["kind"] == "model" and not args.models:
            continue
        if entry['kind'] == 'runtime' and not args.reference_wasm:
            continue
        target = destination(entry)
        if target.exists():
            data = target.read_bytes()
        elif args.verify:
            raise SystemExit(f"Missing: {entry['path']}; run prepare.py --models first")
        else:
            url = f"https://raw.githubusercontent.com/dkaraush/tinyasr/{lock['revision']}/{entry['path']}"
            with urllib.request.urlopen(url, timeout=90) as response:
                data = response.read(entry["bytes"] + 1)
            verify(data, entry)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        verify(data, entry)
        if entry["kind"] != "source":
            manifest["files"][target.name] = {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
        print(f"Verified {entry['path']} ({len(data)} bytes)")
    if not args.verify:
        folder = ROOT / ".local/assets"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    main()
