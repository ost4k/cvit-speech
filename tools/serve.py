"""GET-only loopback static server. No upload, proxy, transcription or telemetry."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
CSP = "; ".join([
    "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'",
    "connect-src 'self'", "style-src 'self'", "img-src 'self'", "media-src blob:",
    "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
])


class StaticHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.headers.get("Host") != f"127.0.0.1:{self.server.server_port}":
            self.send_error(403)
            return
        target = Path(self.translate_path(self.path)).resolve()
        if self.path == '/favicon.ico':
            self.send_response(204)
            self.end_headers()
            return
        if not target.is_relative_to(Path(self.directory).resolve()) or target.is_dir() and urlsplit(self.path).path != "/":
            self.send_error(404)
            return
        super().do_GET()

    def do_HEAD(self):
        self.send_error(405)

    def end_headers(self):
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Permissions-Policy", "microphone=(self), camera=(), geolocation=()")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *_args):
        pass  # No URLs, audio names or transcript content in server logs.


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=18765)
    args = parser.parse_args()
    directory = ROOT / ".local/artifacts/demo"
    if not (directory / "index.html").is_file():
        raise SystemExit("Run python tools/build.py first")
    server = ThreadingHTTPServer(("127.0.0.1", args.port), partial(StaticHandler, directory=str(directory)))
    print(f"Cvit Speech: http://127.0.0.1:{server.server_port} (local demo only)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
