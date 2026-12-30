"""Build the browser engine from the pinned TinyASR source and Cvit's Rust core."""
import hashlib
import json
import subprocess

from build_native import cargo_environment
from prepare import ROOT, destination, verify


def build_wasm():
    lock = json.loads((ROOT / 'upstream.lock.json').read_text())
    for source in (entry for entry in lock['files'] if entry['kind'] == 'source'):
        verify(destination(source).read_bytes(), source)
    cargo, environment = cargo_environment()
    # Preserve explicit target flags such as a local --sysroot. SIMD128 matches
    # the single-threaded upstream browser baseline.
    flags = environment.pop('CARGO_ENCODED_RUSTFLAGS', '').split('\x1f')
    if flags == ['']:
        import shlex
        flags = shlex.split(environment.pop('RUSTFLAGS', ''))
    flags.extend(['-C', 'target-feature=+simd128', '--remap-path-prefix', f'{ROOT}=/cvit-speech'])
    environment['CARGO_ENCODED_RUSTFLAGS'] = '\x1f'.join(flags)
    target = ROOT / '.local/artifacts/wasm/target'
    subprocess.run([cargo, 'build', '--release', '--locked', '--offline', '-p', 'cvit-speech-wasm',
                    '--target', 'wasm32-unknown-unknown', '--target-dir', str(target)],
                   cwd=ROOT, env=environment, check=True)
    data = (target / 'wasm32-unknown-unknown/release/cvit_speech_wasm.wasm').read_bytes()
    return data, {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
