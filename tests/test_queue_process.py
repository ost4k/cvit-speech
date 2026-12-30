"""Real coordinator process restart and worker-disconnect recovery over HTTP."""
from pathlib import Path
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'tools'))
from native_process import serve_queue, stop
from queue_executor import request
from test_queue import REVISION, seed_legacy_task


class ProcessRecoveryTest(unittest.TestCase):
    def test_restarts_retain_results_and_reclaim_disconnected_executor(self):
        scratch = ROOT / '.local/tmp'
        scratch.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=scratch) as directory:
            def start_server():
                process, origin = serve_queue(directory, lease_seconds=1)
                self.addCleanup(stop, process)
                return process, origin
            first, origin = start_server()
            seed_legacy_task(Path(directory))
            seed_legacy_task(Path(directory), index=1)
            accepted = request(origin, '/api/claim', {'executor': 'first-server'})['task']
            result = dict(revision=REVISION, inferenceMs=1, words=[])
            request(origin, '/api/complete', {**accepted, 'result': result})
            disconnected = request(origin, '/api/claim', {'executor': 'closed-browser'})['task']
            # No graceful queue cleanup: coordinator is terminated with one accepted and one active task.
            stop(first)
            time.sleep(1.1)
            second, origin = start_server()
            self.assertEqual(request(origin, '/api/status')['done'], 1)
            replacement = request(origin, '/api/claim', {'executor': 'replacement'})['task']
            self.assertEqual(replacement['id'], disconnected['id'])
            self.assertNotEqual(replacement['token'], disconnected['token'])
            request(origin, '/api/complete', {**replacement, 'result': result})
            status = request(origin, '/api/status')
            self.assertEqual((status['done'], status['attempts']), (2, 3))
            stop(second)


if __name__ == '__main__':
    unittest.main()
