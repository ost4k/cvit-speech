"""Offline build of the vendored engine; no global toolchain changes."""
import argparse
import gzip
import json
import os
from pathlib import Path
import shutil
import subprocess

from prepare import ROOT, destination, verify
from licenses import copy_native_notices


def cargo_environment():
    cargo = shutil.which('cargo')
    if not cargo:
        candidates = sorted((Path.home() / '.rustup/toolchains').glob('stable-*/bin/cargo.exe'))
        cargo = str(candidates[0]) if candidates else None
    if not cargo:
        raise SystemExit('A local Rust toolchain is required.')
    environment = os.environ.copy()
    environment['PATH'] = str(Path(cargo).parent) + os.pathsep + environment['PATH']
    return cargo, environment


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--test', action='store_true', help='Run Rust workspace tests on the host')
    args = parser.parse_args()
    target = ROOT / '.local/artifacts/native'
    target.mkdir(parents=True, exist_ok=True)
    for entry in json.loads((ROOT / 'upstream.lock.json').read_text())['files']:
        if entry['kind'] == 'source':
            verify(destination(entry).read_bytes(), entry)
        elif entry['kind'] == 'model' and not args.test:
            data = destination(entry).read_bytes()
            verify(data, entry)
            (target / Path(entry['path']).name.removesuffix('.gz')).write_bytes(gzip.decompress(data))
    cargo, build_env = cargo_environment()
    command = [cargo, 'test' if args.test else 'build', '--offline', '--locked', '--release',
               '--manifest-path', str(ROOT / 'Cargo.toml'), '--target-dir', str(target / 'target'), '-p', 'speech-executor']
    if args.test:
        command.extend(['-p', 'cvit-speech-core'])
    if os.name == 'nt' and not shutil.which('link.exe'):
        vswhere = Path(os.environ.get('ProgramFiles(x86)', 'C:/Program Files (x86)')) / 'Microsoft Visual Studio/Installer/vswhere.exe'
        install = subprocess.check_output([str(vswhere), '-latest', '-products', '*', '-property', 'installationPath'], text=True).strip()
        setup = Path(install) / 'VC/Auxiliary/Build/vcvars64.bat'
        script = target / 'build.cmd'
        script.write_text('@echo off\ncall "' + str(setup) + '" >nul\nif errorlevel 1 exit /b 1\n' +
                          subprocess.list2cmdline(command) + '\n', encoding='utf-8')
        subprocess.run(['cmd.exe', '/d', '/c', str(script)], env=build_env, check=True)
    else:
        subprocess.run(command, env=build_env, check=True)
    if not args.test:
        copy_native_notices(target / 'licenses', cargo, build_env)
        print('Native executor built offline; model files verified against upstream.lock.json.')


if __name__ == '__main__':
    main()
