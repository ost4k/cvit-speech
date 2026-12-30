"""Local launchers for the Rust CLI. Work and result state remain in the Rust process."""
import json
import os
from pathlib import Path
import subprocess


ROOT = Path(__file__).resolve().parents[1]
EXECUTABLE = ROOT / '.local/artifacts/native/target/release' / ('speech-executor.exe' if os.name == 'nt' else 'speech-executor')
DEMO = ROOT / '.local/artifacts/demo'


def command(*args):
    if not EXECUTABLE.is_file():
        raise FileNotFoundError('Run python tools/build_native.py first')
    return [str(EXECUTABLE), *map(str, args)]


def capture(*args):
    return json.loads(subprocess.check_output(command(*args), encoding='utf-8'))


def spawn(*args):
    return subprocess.Popen(command(*args), stdout=subprocess.PIPE, encoding='utf-8',
                            creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
    process.stdout.close()


def queue_command(directory, port, lease_seconds):
    return ('queue-serve', '--directory', directory, '--port', port, '--lease-seconds',
            lease_seconds, '--static-dir', DEMO)


def serve_queue(directory, port=0, lease_seconds=30):
    process = spawn(*queue_command(directory, port, lease_seconds))
    try:
        origin = process.stdout.readline().strip()
        if not origin.startswith('http://127.0.0.1:'):
            raise RuntimeError('Native queue server did not start')
    except BaseException:
        stop(process)
        raise
    return process, origin
