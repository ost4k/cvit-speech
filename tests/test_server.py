"""Exercise only the task-owned static server on an ephemeral loopback port."""

from functools import partial
from http.server import ThreadingHTTPServer
import importlib.util
from pathlib import Path
import sys
import threading
import unittest
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('speech_server', ROOT / 'tools/serve.py')
server_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server_module)
sys.path.insert(0, str(ROOT / 'tools'))
from serve_lab import TrialHandler


class StaticServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), partial(server_module.StaticHandler, directory=str(ROOT / '.local/artifacts/demo')))
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.origin = f'http://127.0.0.1:{cls.server.server_port}'

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def test_static_only_headers_and_query(self):
        with urllib.request.urlopen(self.origin + '/?test=own-fixture') as response:
            self.assertEqual(response.status, 200)
            self.assertIn("connect-src 'self'", response.headers['Content-Security-Policy'])
            self.assertIn("form-action 'none'", response.headers['Content-Security-Policy'])
            self.assertIn('microphone=(self)', response.headers['Permissions-Policy'])
            self.assertIn('camera=()', response.headers['Permissions-Policy'])
            self.assertIn(b'Cvit Speech', response.read())

    def test_upload_and_host_rebinding_are_rejected(self):
        for request, status in [
            (urllib.request.Request(self.origin + '/', data=b'non-sensitive-test', method='POST'), 501),
            (urllib.request.Request(self.origin + '/', headers={'Host': 'untrusted.invalid'}), 403),
            (urllib.request.Request(self.origin + '/assets/'), 404),
        ]:
            with self.assertRaises(urllib.error.HTTPError) as error:
                urllib.request.urlopen(request)
            self.assertEqual(error.exception.code, status)
            error.exception.close()


class LabServerTest(unittest.TestCase):
    def test_upload_requires_same_origin_and_bounded_audio(self):
        handler = partial(TrialHandler, directory=str(ROOT / '.local/artifacts/demo'))
        with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            origin = f'http://127.0.0.1:{server.server_port}'
            try:
                for request, status in [
                    (urllib.request.Request(origin + '/trial/run', data=b'fixture', method='POST'), 403),
                    (urllib.request.Request(origin + '/trial/run', data=b'fixture',
                                            headers={'Origin': origin}, method='POST'), 400),
                    (urllib.request.Request(origin + '/trial/capacity',
                                            headers={'Host': 'untrusted.invalid'}), 403),
                    (urllib.request.Request(origin + '/trial/missing'), 404),
                    (urllib.request.Request(origin + '/private/input.audio'), 404),
                ]:
                    with self.assertRaises(urllib.error.HTTPError) as error:
                        urllib.request.urlopen(request, timeout=5)
                    self.assertEqual(error.exception.code, status)
                    error.exception.close()
            finally:
                server.shutdown()
                thread.join()


if __name__ == '__main__':
    unittest.main()
