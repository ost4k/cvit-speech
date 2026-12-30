"""Copy distributed notices and inventory the locked native dependency graph."""
import json
from pathlib import Path
import shutil
import subprocess

from prepare import ROOT


def copy_notices(directory, environment, browser=False, reader=False):
    directory.mkdir(parents=True, exist_ok=True)
    for obsolete in ('Cvit-Speech-GPL-3.0.txt', 'TinyASR-GPL-3.0.txt'):
        (directory / obsolete).unlink(missing_ok=True)
    shutil.copy2(ROOT / 'LICENSE', directory / 'Cvit-Speech-Apache-2.0.txt')
    shutil.copy2(ROOT / 'THIRD_PARTY_NOTICES.md', directory / 'THIRD_PARTY_NOTICES.txt')
    shutil.copy2(ROOT / 'vendor/tinyasr/README.md', directory / 'TinyASR-README.md')
    shutil.copy2(ROOT / 'vendor/tinyasr/LICENSE', directory / 'TinyASR-Apache-2.0.txt')
    for file in (ROOT / 'licenses').iterdir():
        if reader and not file.name.startswith(('rust-', 'Silero-')):
            continue
        if file.name.startswith(('rust-', 'Silero-')) or (browser and file.name != 'SQLite-Public-Domain.txt') or (
                not browser and file.name == 'SQLite-Public-Domain.txt'):
            shutil.copy2(file, directory / file.name)
    rustc = shutil.which('rustc', path=environment['PATH'])
    if not rustc:
        raise FileNotFoundError('The selected Rust compiler is required for stdlib notices')
    sysroot = subprocess.check_output([rustc, '--print', 'sysroot'], cwd=ROOT, env=environment,
                                      encoding='utf-8').strip()
    stdlib = Path(sysroot) / 'share/doc/rust/COPYRIGHT-library.html'
    shutil.copy2(stdlib, directory / 'Rust-stdlib-COPYRIGHT.html')
    return rustc


def copy_native_notices(directory, cargo, environment):
    rustc = copy_notices(directory, environment)
    version = subprocess.check_output([rustc, '-vV'], cwd=ROOT, env=environment, encoding='utf-8')
    target = next(line.split(': ', 1)[1] for line in version.splitlines() if line.startswith('host: '))
    cargo_metadata = subprocess.check_output([cargo, 'metadata', '--format-version', '1', '--locked', '--offline',
        '--filter-platform', target], cwd=ROOT, env=environment, encoding='utf-8')
    metadata = json.loads(cargo_metadata)
    packages = {entry['id']: entry for entry in metadata['packages']}
    edges = {entry['id']: entry['dependencies'] for entry in metadata['resolve']['nodes']}
    pending = [next(key for key, entry in packages.items() if entry['name'] == 'speech-executor')]
    seen = set()
    records = []
    while pending:
        key = pending.pop()
        if key in seen:
            continue
        seen.add(key)
        pending.extend(edges[key])
        package = packages[key]
        if not (package['source'] or '').startswith('registry+'):
            continue
        package_dir = Path(package['manifest_path']).parent
        label = f"{package['name']}-{package['version']}"
        output = directory / 'crates' / label
        candidates = [path for path in package_dir.iterdir() if path.is_file() and path.name.upper().startswith(
            ('LICENSE', 'LICENCE', 'COPYING', 'NOTICE', 'COPYRIGHT', 'UNLICENSE'))]
        if package['license_file']:
            declared = package_dir / package['license_file']
            if declared.is_file() and declared not in candidates:
                candidates.append(declared)
        files = []
        for candidate in sorted(candidates):
            output.mkdir(parents=True, exist_ok=True)
            name = candidate.name if candidate.suffix else f'{candidate.name}.txt'
            shutil.copy2(candidate, output / name)
            files.append(f'crates/{label}/{name}')
        records.append(dict(name=package['name'], version=package['version'], license=package['license'],
                            source=package['repository'], files=files))
    (directory / 'rust-dependencies.json').write_text(json.dumps(dict(target=target, packages=sorted(
        records, key=lambda entry: (entry['name'], entry['version']))), indent=2) + '\n', encoding='utf-8')
