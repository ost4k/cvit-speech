"""Read a job's local audio and emit final transcript JSON on stdout."""
import argparse
from pathlib import Path
import subprocess
import sys

from native_process import command


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--audio', type=Path, required=True)
    parser.add_argument('--scratch-dir', type=Path, required=True)
    parser.add_argument('--language', choices=('uk', 'en', 'uk,en'), required=True)
    parser.add_argument('--workers', type=int, choices=range(1, 9), default=1)
    parser.add_argument('--max-bytes', type=int, default=512 * 1024 * 1024)
    parser.add_argument('--max-seconds', type=float, default=10800)
    args = parser.parse_args()
    try:
        return subprocess.call(command('transcribe', '--audio', args.audio.resolve(strict=True),
                                       '--scratch-dir', args.scratch_dir, '--language', args.language,
                                       '--workers', args.workers, '--max-bytes', args.max_bytes,
                                       '--max-seconds', args.max_seconds))
    except OSError:
        print('Audiobook transcription failed.', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
