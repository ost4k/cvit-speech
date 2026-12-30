"""Assemble an isolated static demo; no package registry, bundler or network."""

import argparse
import json
import hashlib
from pathlib import Path
import shutil

from prepare import ROOT, destination, verify
from build_wasm import build_wasm
from build_native import cargo_environment
from licenses import copy_notices


def build_reader(lock, wasm, wasm_manifest):
    _, build_env = cargo_environment()
    # Ship the standalone ES modules with their relative worker/asset URLs.
    # A fresh staging directory prevents old decoder files leaking into Reader.
    import tempfile
    with tempfile.TemporaryDirectory(dir=ROOT / ".local/artifacts") as tmp:
        reader = Path(tmp)
        for name in ('local-speech', 'browser-runtime', 'core', 'audio', 'speech-client',
                     'live-dictation', 'microphone', 'microphone-worklet', 'speech-worker',
                     'model-manifest'):
            shutil.copy2(ROOT / 'app' / (name + '.mjs'), reader)
        shutil.copy2(ROOT / 'LICENSE', reader)
        notices = (ROOT / 'THIRD_PARTY_NOTICES.md').read_text(encoding='utf-8')
        notices = notices.split('FLEURS recordings')[0] + notices[notices.index('Training-data attribution'):notices.index('Audiobook decoder bundle:')]
        notices += 'The Rust standard-library attribution report is in licenses/Rust-stdlib-COPYRIGHT.html.\n'
        (reader / 'THIRD_PARTY_NOTICES.md').write_text(notices, encoding='utf-8')
        copy_notices(reader / 'licenses', build_env, reader=True)
        (reader / 'assets').mkdir()
        (reader / 'licenses/THIRD_PARTY_NOTICES.txt').write_text(notices, encoding='utf-8')
        (reader / 'assets/cvit-speech.wasm').write_bytes(wasm)
        (reader / 'wasm-manifest.mjs').write_text(
            f'export const WASM = Object.freeze({json.dumps(wasm_manifest)});\n', encoding='utf-8')
        for entry in lock['files']:
            if entry['kind'] == 'model':
                shutil.copy2(destination(entry), reader / 'assets')
        (reader / 'package.json').write_text(json.dumps({
            'name': '@cvit/speech', 'private': True, 'type': 'module', 'license': 'Apache-2.0',
            'version': json.loads((ROOT / 'package.json').read_text())['version'],
            'exports': {'./browser': './local-speech.mjs'}
        }), encoding='utf-8')
        print(shutil.make_archive(str(reader.parent / 'cvit-speech-reader'), 'zip', reader))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reader-only', action='store_true', help='Build only the chat package without demo dependencies')
    args = parser.parse_args()
    lock = json.loads((ROOT / "upstream.lock.json").read_text())
    for entry in lock["files"]:
        if entry['kind'] == 'runtime':
            continue
        target = destination(entry)
        if not target.is_file():
            raise SystemExit("Missing upstream files. Run python tools/prepare.py --models")
        verify(target.read_bytes(), entry)
    wasm, wasm_manifest = build_wasm()
    build_reader(lock, wasm, wasm_manifest)
    if args.reader_only:
        return
    fixtures = json.loads((ROOT / 'tests/fixtures/human-manifest.json').read_text(encoding='utf-8'))
    for name, record in fixtures.items():
        data = (ROOT / f'tests/fixtures/human-{name}.wav').read_bytes()
        if hashlib.sha256(data).hexdigest() != record['sha256']:
            raise SystemExit(f'Fixture integrity failure: {name}')
    output = ROOT / ".local/artifacts/demo"
    output.mkdir(parents=True, exist_ok=True)
    shutil.copytree(ROOT / "app", output, dirs_exist_ok=True)
    shutil.copytree(ROOT / 'examples/browser', output, dirs_exist_ok=True)
    vendor = output / 'vendor'
    vendor.mkdir(exist_ok=True)
    package = ROOT / 'examples/audiobook/node_modules/ogg-opus-decoder'
    if not package.exists():
        raise SystemExit('Run npm ci --prefix examples/audiobook --ignore-scripts to install the pinned local Opus decoder')
    decoder_lock = json.loads((ROOT / 'decoder.lock.json').read_text())
    decoder_data = (package / decoder_lock['file']).read_bytes()
    if len(decoder_data) != decoder_lock['bytes'] or hashlib.sha256(decoder_data).hexdigest() != decoder_lock['sha256']:
        raise SystemExit('Opus decoder bundle integrity failure; reinstall from package-lock.json')
    (vendor / 'ogg-opus-decoder.min.js').write_bytes(decoder_data)
    assets = output / 'assets'
    assets.mkdir(exist_ok=True)
    for obsolete in ('tinyasr.wasm', 'manifest.json'):
        (assets / obsolete).unlink(missing_ok=True)
    for entry in lock['files']:
        if entry['kind'] == 'model':
            source = destination(entry)
            shutil.copy2(source, assets / source.name)
    (assets / 'cvit-speech.wasm').write_bytes(wasm)
    (output / 'wasm-manifest.mjs').write_text(
        f'export const WASM = Object.freeze({json.dumps(wasm_manifest)});\n', encoding='utf-8')
    samples = output / 'samples'
    samples.mkdir(exist_ok=True)
    for name in ['human-uk.wav', 'human-en.wav', 'human-mixed.wav', 'human-manifest.json']:
        shutil.copy2(ROOT / 'tests/fixtures' / name, samples / name)
    shutil.copy2(ROOT / "vendor/tinyasr/LICENSE", output / "COPYING")
    shutil.copy2(ROOT / 'THIRD_PARTY_NOTICES.md', output / 'THIRD_PARTY_NOTICES.txt')
    _, build_env = cargo_environment()
    copy_notices(output / 'licenses', build_env, browser=True)
    print(f"Static demo ready: {output}")


if __name__ == "__main__":
    main()
