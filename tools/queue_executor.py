"""Launch a native queue worker or inspect the loopback protocol in local tests."""
import argparse
import json
from types import SimpleNamespace
import urllib.request
from urllib.parse import urlsplit

from native_process import spawn, stop


def request(origin, route, payload=None, binary=False):
    parsed = urlsplit(origin)
    if (parsed.scheme != 'http' or parsed.hostname != '127.0.0.1' or not parsed.port or
            parsed.path not in ('', '/') or parsed.username or parsed.password or parsed.query or parsed.fragment):
        raise ValueError('Only explicit loopback queue origins are accepted')
    data = None if payload is None else json.dumps(payload, allow_nan=False).encode()
    req = urllib.request.Request(origin.rstrip('/') + route, data=data, headers={'Content-Type': 'application/json'})

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *_args, **_kwargs):
            return None

    with urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect()).open(req, timeout=15) as response:
        value = response.read(8 * 1024 * 1024 + 1)
    if len(value) > 8 * 1024 * 1024:
        raise ValueError('Oversized queue response')
    return value if binary else json.loads(value)


def run(origin, executor, threads=1, ready=None, language='uk'):
    process = spawn('queue-worker', '--origin', origin, '--executor', executor, '--threads', threads,
                    '--language', language)
    try:
        first = process.stdout.readline()
        if not first:
            raise RuntimeError('Native queue worker did not start')
        if ready:
            ready(SimpleNamespace(process=process, ready=json.loads(first)))
        output = process.stdout.read()
        if process.wait():
            raise RuntimeError('Native queue worker stopped')
        return json.loads(output)['completed']
    finally:
        stop(process)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--origin', required=True)
    parser.add_argument('--executor', default='native-server')
    parser.add_argument('--threads', type=int, default=1)
    parser.add_argument('--language', choices=('uk', 'en', 'uk,en'), default='uk')
    args = parser.parse_args()
    print(json.dumps({'completed': run(args.origin, args.executor, args.threads, language=args.language)}))
