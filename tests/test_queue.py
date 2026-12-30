"""The Rust queue preserves the legacy SQLite rows and the loopback API."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'tools'))
from native_process import capture, serve_queue, stop
from queue_executor import request
from server.resources import MIB, capacity, choose_configuration

REVISION = json.loads((ROOT / 'upstream.lock.json').read_text())['revision']


def seed_legacy_task(directory, index=0):
    pcm = directory / f'audio-{index}.f32'
    data = b'\0' * 64000
    pcm.write_bytes(data)
    with closing(sqlite3.connect(directory / 'queue.sqlite3')) as db, db:
        db.execute('''INSERT INTO tasks (fingerprint,pcm,sha,language,start,duration,lower,upper)
                      VALUES (?,?,?,?,?,1,?,?)''',
                   (f'fixture-{index}', pcm.name, hashlib.sha256(data).hexdigest(), 'uk', index, index, index + 1))
    return pcm


class QueueTest(unittest.TestCase):
    def setUp(self):
        scratch = ROOT / '.local/tmp'
        scratch.mkdir(parents=True, exist_ok=True)
        temp = tempfile.TemporaryDirectory(dir=scratch)
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.process, self.origin = serve_queue(self.directory, lease_seconds=10)
        self.addCleanup(stop, self.process)
        self.pcm = seed_legacy_task(self.directory)

    def api(self, route, payload=None, binary=False):
        return request(self.origin, f'/api/{route}', payload, binary)

    def claim(self, executor):
        return self.api('claim', {'executor': executor})['task']

    def complete(self, task):
        return self.api('complete', {**task, 'result': dict(revision=REVISION, inferenceMs=1,
            words=[dict(text='Test', start=0.1, end=0.6)])})

    def expect_status(self, code, task):
        with self.assertRaises(urllib.error.HTTPError) as error:
            task()
        self.assertEqual(error.exception.code, code)
        error.exception.close()

    def test_concurrent_claim_has_one_owner(self):
        with ThreadPoolExecutor(max_workers=8) as pool:
            tasks = list(pool.map(self.claim, (f'worker-{index}' for index in range(8))))
        self.assertEqual(sum(task is not None for task in tasks), 1)

    def test_stale_result_and_heartbeat_are_fenced(self):
        old = self.claim('closed-tab')
        with closing(sqlite3.connect(self.directory / 'queue.sqlite3')) as db, db:
            db.execute('UPDATE tasks SET expires=0 WHERE id=?', [old['id']])
        replacement = self.claim('replacement')
        self.assertNotEqual(old['token'], replacement['token'])
        self.expect_status(409, lambda: self.complete(old))
        self.expect_status(409, lambda: self.api('renew', old))
        self.complete(replacement)
        self.expect_status(409, lambda: self.complete(replacement))
        result = capture('queue-result', '--directory', self.directory)
        self.assertEqual(result['words'][0]['text'], 'Test')
        self.assertEqual(result['status']['attempts'], 2)

    def test_heartbeat_extends_ownership(self):
        task = self.claim('slow-server')
        near_expiry = time.time() + 2
        with closing(sqlite3.connect(self.directory / 'queue.sqlite3')) as db, db:
            db.execute('UPDATE tasks SET expires=? WHERE id=?', [near_expiry, task['id']])
            self.assertEqual(db.execute('SELECT expires FROM tasks').fetchone()[0], near_expiry)
        self.api('renew', task)
        with closing(sqlite3.connect(self.directory / 'queue.sqlite3')) as db:
            self.assertGreater(db.execute('SELECT expires FROM tasks').fetchone()[0], near_expiry)
        self.assertIsNone(self.claim('helper'))
        self.complete(task)

    def test_invalid_result_does_not_publish(self):
        task = self.claim('bad')
        for result in (
            dict(revision='wrong', inferenceMs=1, words=[]),
            dict(revision=REVISION, inferenceMs=1, words=[dict(text='bad', start=0.9, end=0.1)]),
            dict(revision=REVISION, inferenceMs=1, words=[dict(text='bad', start='NaN', end=0.1)]),
        ):
            self.expect_status(400, lambda: self.api('complete', {**task, 'result': result}))
        self.assertEqual(self.api('status')['done'], 0)
        self.complete(task)

    def test_changed_pcm_is_rejected_by_hash(self):
        task = self.claim('server')
        self.pcm.write_bytes(b'\1' + self.pcm.read_bytes()[1:])
        self.expect_status(400, lambda: self.api('audio', task, binary=True))

    def test_private_storage_origin_body_and_public_wasm(self):
        for path in ('/queue.sqlite3', f'/{self.pcm.name}', '/assets/../../queue.sqlite3'):
            self.expect_status(404, lambda: request(self.origin, path))
        for headers in ({'Origin': 'https://example.org'}, {'Host': 'example.org'}):
            claim = urllib.request.Request(self.origin + '/api/claim', data=b'{"executor":"fixture"}',
                headers={'Content-Type': 'application/json', **headers})
            self.expect_status(403, lambda: urllib.request.urlopen(claim, timeout=5))
        oversized = urllib.request.Request(self.origin + '/api/claim', data=b' ' * (2 * 1024 * 1024 + 1),
            headers={'Content-Type': 'application/json'})
        self.expect_status(400, lambda: urllib.request.urlopen(oversized, timeout=5))
        task = self.claim('valid')
        self.assertEqual(hashlib.sha256(self.api('audio', task, binary=True)).hexdigest(), task['sha256'])
        self.expect_status(409, lambda: self.api('audio', {**task, 'token': 'wrong'}))
        self.assertTrue(request(self.origin, '/assets/cvit-speech.wasm', binary=True).startswith(b'\0asm'))
        self.assertIn(b'export const WASM', request(self.origin, '/wasm-manifest.mjs', binary=True))


class AdmissionTest(unittest.TestCase):
    def test_resource_admission_reserves_and_budgets(self):
        base = dict(usableLogicalCpus=32, availableMemoryBytes=8 * 1024 * MIB)
        self.assertEqual(capacity(base), 4)
        self.assertEqual(capacity(base, threads=2), 2)
        self.assertEqual(capacity({**base, 'availableMemoryBytes': 2100 * MIB}), 0)
        self.assertEqual(capacity({**base, 'availableMemoryBytes': None}), 0)
        self.assertEqual(capacity({**base, 'usableLogicalCpus': 1}, threads=2), 0)

    def test_calibration_selection_is_host_and_budget_scoped(self):
        resources = dict(cpu='test', usableLogicalCpus=32, availableMemoryBytes=8 * 1024 * MIB)
        calibration = dict(resources=resources, configurations=[
            dict(workers=4, threads=1, wallSeconds=5), dict(workers=1, threads=2, wallSeconds=8)])
        self.assertEqual(choose_configuration(resources, calibration)['workers'], 4)
        self.assertEqual(choose_configuration(resources, calibration, cpu_budget=2)['threads'], 2)
        self.assertEqual(choose_configuration({**resources, 'cpu': 'other'}, calibration)['reason'],
                         'conservative budget; no matching calibration')
