"""Opt-in loopback UI for browser or native transcription."""
import argparse
from functools import partial
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Lock, Thread
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
DEMO = ROOT / '.local/artifacts/demo'
PRIVATE = ROOT / '.local/tmp/speech-lab'
sys.path.insert(0, str(ROOT))
from serve import StaticHandler
from audiobook_transcription import MAX_BYTES, transcribe
from server.resources import capacity, memory_bytes

slots = 0
lock = Lock()
job = None


def process(scratch, language, effort, state):
    try:
        directory = Path(scratch.name)
        def update_progress(**fields):
            with lock:
                state.update(fields)

        result = transcribe(directory / 'input.audio', directory, language, effort, slots, update_progress)
        update_progress(phase='done', words=result['words'])
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        message = str(error) if isinstance(error, ValueError) and str(error).startswith(('Use a WAV or Ogg Opus file.', 'The recording must be 3 hours or shorter.')) else 'The server could not process the recording.'
        with lock:
            state.update(phase='error', error=message)
    finally:
        scratch.cleanup()


class TrialHandler(StaticHandler):
    def send_json(self, body, status=200):
        payload = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    @property
    def origin(self):
        return f'http://127.0.0.1:{self.server.server_port}'

    def local_request(self, *, post=False):
        return (self.headers.get('Host') == self.origin.removeprefix('http://')
                and self.headers.get('Origin', '' if post else self.origin) == self.origin)

    def do_GET(self):
        if not self.path.startswith('/trial/'):
            return super().do_GET()
        if not self.local_request():
            return self.send_json({'error': 'The request origin is not allowed.'}, 403)
        if self.path == '/trial/capacity':
            return self.send_json({'slots': slots})
        with lock:
            state = dict(job) if job and self.path == f"/trial/{job['id']}" else None
        return self.send_json(state or {'error': 'The run is unavailable.'}, 200 if state else 404)

    def do_POST(self):
        global job
        if self.path != '/trial/run' or not self.local_request(post=True):
            return self.send_json({'error': 'The request origin is not allowed.'}, 403)
        effort = self.headers.get('X-Speech-Effort')
        language = self.headers.get('X-Speech-Language')
        try:
            length = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            length = 0
        minimum = {'eco': 1, 'auto': 2, 'max': 4}.get(effort, slots + 1)
        if self.headers.get_content_type() != 'application/octet-stream' or not 0 < length <= MAX_BYTES:
            return self.send_json({'error': 'The recording must be 512 MiB or smaller.'}, 400)
        if minimum > slots or language not in ('uk', 'en', 'uk,en'):
            return self.send_json({'error': 'The selected mode is currently unavailable.'}, 400)
        with lock:
            occupied = job and job['phase'] not in ('done', 'error')
            if not occupied:
                job = state = {'id': uuid4().hex, 'phase': 'preparing'}
        if occupied:
            return self.send_json({'error': 'The server is already processing a recording.'}, 409)
        scratch = None
        try:
            scratch = TemporaryDirectory(prefix='speech-', dir=PRIVATE)
            self.connection.settimeout(20)
            with (Path(scratch.name) / 'input.audio').open('wb') as output:
                while length:
                    block = self.rfile.read(min(length, 256 * 1024))
                    if not block:
                        raise OSError('Interrupted upload')
                    output.write(block)
                    length -= len(block)
        except OSError:
            if scratch:
                scratch.cleanup()
            with lock:
                state.update(phase='error', error='The upload was interrupted.')
            return self.send_json({'error': 'The upload was interrupted.'}, 400)
        Thread(target=process, args=(scratch, language, effort, state), daemon=True).start()
        return self.send_json({'id': state['id']}, 202)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=18767)
    args = parser.parse_args()
    if not (DEMO / 'index.html').is_file():
        raise SystemExit('Run python tools/build.py first')
    PRIVATE.mkdir(parents=True, exist_ok=True)
    _, free = memory_bytes()
    native = ROOT / '.local/artifacts/native'
    executor = 'speech-executor.exe' if os.name == 'nt' else 'speech-executor'
    required = (native / 'target/release' / executor, native / 'en-ru-uk.tzf', native / 'silero_vad.onnx')
    if all(path.is_file() for path in required) and all(shutil.which(command) for command in ('ffmpeg', 'ffprobe')):
        cpu_count = getattr(os, 'process_cpu_count', os.cpu_count)
        slots = capacity({'availableMemoryBytes': free, 'usableLogicalCpus': cpu_count() or 1},
                         cpu_budget=8, memory_budget_mib=2048)
    server = ThreadingHTTPServer(('127.0.0.1', args.port), partial(TrialHandler, directory=str(DEMO)))
    print(f'http://127.0.0.1:{server.server_port}/ (server slots: {slots})', flush=True)
    with server:
        server.serve_forever()
