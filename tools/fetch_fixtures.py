"""Acquire two attributed public FLEURS validation recordings; never user audio."""

import array
import hashlib
import io
import json
from pathlib import Path
import urllib.request
import wave
import sys

ROOT = Path(__file__).resolve().parents[1]


def main():
    folder = ROOT / "tests/fixtures"
    existing = folder / 'human-manifest.json'
    expected = json.loads(existing.read_text(encoding='utf-8')) if existing.exists() else None
    records = {}
    for language, config in [("uk", "uk_ua"), ("en", "en_us")]:
        url = f"https://datasets-server.huggingface.co/rows?dataset=google%2Ffleurs&config={config}&split=validation&offset=0&length=1"
        with urllib.request.urlopen(url, timeout=30) as response:
            row = json.loads(response.read(200000))["rows"][0]["row"]
        audio = row["audio"][0]
        with urllib.request.urlopen(audio["src"], timeout=30) as response:
            data = response.read(2 * 1024 * 1024 + 1)
        if len(data) > 2 * 1024 * 1024:
            raise ValueError("Public fixture exceeded its size bound")
        offset = 12
        encoding = width = rate = channels = frames = None
        while offset + 8 <= len(data):
            kind = data[offset:offset + 4]
            size = int.from_bytes(data[offset + 4:offset + 8], 'little')
            block = data[offset + 8:offset + 8 + size]
            if len(block) != size:
                raise ValueError('Truncated public WAV')
            if kind == b'fmt ':
                encoding = int.from_bytes(block[0:2], 'little')
                channels = int.from_bytes(block[2:4], 'little')
                rate = int.from_bytes(block[4:8], 'little')
                width = int.from_bytes(block[14:16], 'little') // 8
            elif kind == b'data':
                frames = block
            offset += 8 + size + size % 2
        if channels != 1 or rate != 16000 or not (encoding == 1 and width in [2, 4] or encoding == 3 and width == 4) or not frames:
            raise ValueError('Expected public mono PCM/float32 16kHz WAV')
        if width == 4:
            samples = array.array('f' if encoding == 3 else 'i', frames)
            if sys.byteorder != 'little':
                samples.byteswap()
            pcm16 = array.array('h', (max(-32768, min(32767, round(sample * 32768))) if encoding == 3 else sample >> 16 for sample in samples))
            if sys.byteorder != 'little':
                pcm16.byteswap()
            frames = pcm16.tobytes()
        destination = io.BytesIO()
        with wave.open(destination, 'wb') as output:
            output.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            output.writeframes(frames)
        data = destination.getvalue()
        if expected and hashlib.sha256(data).hexdigest() != expected[language]['sha256']:
            raise ValueError(f'Public fixture changed upstream: {language}; preserve pinned local fixtures')
        (folder / f"human-{language}.wav").write_bytes(data)
        records[language] = {"dataset": "google/fleurs", "config": config, "split": "validation", "rowIndex": 0,
            "id": row["id"], "path": Path(row["path"]).name, "reference": row["raw_transcription"],
            "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data), "license": "CC-BY-4.0",
            "attribution": "Google FLEURS / FLoRes-101 speech and text contributors; Conneau et al. (2022)",
            "source": "https://huggingface.co/datasets/google/fleurs", "changes": f"Viewer-provided WAV (encoding {encoding}, {width * 8} bit) converted to canonical PCM16 WAV; no trimming"}
        print(f"Verified public {language} WAV ({len(data)} bytes)")
    with wave.open(str(folder / "human-uk.wav"), "rb") as uk, wave.open(str(folder / "human-en.wav"), "rb") as en:
        with wave.open(str(folder / "human-mixed.wav"), "wb") as output:
            output.setparams(uk.getparams())
            output.writeframes(uk.readframes(uk.getnframes()) + b"\0\0" * 16000 + en.readframes(en.getnframes()))
    records["mixed"] = {"reference": records["uk"]["reference"] + " " + records["en"]["reference"],
        "license": "CC-BY-4.0", "changes": "Concatenated uk and en validation row 0, with 1 second inserted silence; two speakers, sentence-level switch",
        "sha256": hashlib.sha256((folder / "human-mixed.wav").read_bytes()).hexdigest()}
    (folder / "human-manifest.json").write_text(json.dumps(records, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
