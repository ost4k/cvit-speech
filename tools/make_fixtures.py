"""Create public-content synthetic speech fixtures using an installed eSpeak NG."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import wave

ROOT = Path(__file__).resolve().parents[1]
TEXT = {
    "uk": "Вітаю. Сьогодні ми перевіряємо розпізнавання української мови. Аудіо залишається на цьому пристрої.",
    "en": "Hello. Today we are testing local speech recognition. The audio stays on this device.",
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--espeak", default="espeak-ng")
    args = parser.parse_args()
    folder = ROOT / "tests/fixtures"
    folder.mkdir(parents=True, exist_ok=True)
    for language, text in TEXT.items():
        subprocess.run([args.espeak, "-v", language, "-s", "145", "-w", str(folder / f"{language}.wav"), "--stdin"], input=text.encode(), check=True)
    with wave.open(str(folder / "uk.wav"), "rb") as uk, wave.open(str(folder / "en.wav"), "rb") as en:
        assert uk.getparams()[:3] == en.getparams()[:3]
        rate = uk.getframerate()
        ukrainian = uk.readframes(uk.getnframes())
        english = en.readframes(en.getnframes())
        with wave.open(str(folder / "mixed.wav"), "wb") as output:
            output.setparams(uk.getparams())
            output.writeframes(ukrainian + b"\0\0" * rate + english)
    manifest = {
        "generator": subprocess.run([args.espeak, "--version"], capture_output=True, text=True, check=True).stdout.splitlines()[0],
        "type": "synthetic smoke fixtures; not human-speech qualification",
        "text": {**TEXT, "mixed": TEXT["uk"] + " " + TEXT["en"]},
        "sha256": {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in folder.glob("*.wav")},
        "mixedConstruction": "uk.wav + 1 second silence + en.wav; sentence-level language switch",
    }
    (folder / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("Generated synthetic Ukrainian, English and mixed fixtures")


if __name__ == "__main__":
    main()
