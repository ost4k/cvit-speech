"""Bridge native progress events into the local demo's existing presentation API."""
import json

from native_process import spawn, stop


MAX_BYTES = 512 * 1024 * 1024
MEDIA_ERRORS = {
    'format': 'Use a WAV or Ogg Opus file.',
    'duration': 'The recording must be 3 hours or shorter.',
}


def transcribe(audio, directory, language, effort, slots, on_progress):
    process = spawn('transcribe-progress', '--audio', audio, '--scratch-dir', directory,
                    '--language', language, '--effort', effort, '--workers', slots)
    result = None
    error = None
    try:
        for line in process.stdout:
            message = json.loads(line)
            if 'progress' in message:
                on_progress(**message['progress'])
            elif 'result' in message:
                result = message['result']
            elif 'error' in message:
                error = MEDIA_ERRORS.get(message['error'])
        if process.wait() or result is None:
            if error:
                raise ValueError(error)
            raise RuntimeError('Native audiobook transcription failed')
        return result
    finally:
        stop(process)
