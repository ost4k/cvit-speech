"""Build local distribution archives from a clean source export, without publishing."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED

from prepare import ROOT, destination, verify


def main():
    if subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT):
        raise SystemExit("Commit source changes before packaging")
    version = json.loads((ROOT / "package.json").read_text())["version"]
    artifacts = ROOT / ".local/artifacts"
    output = artifacts / f"cvit-speech-{version}"
    output.mkdir(exist_ok=True)
    source = output / f"cvit-speech-{version}-source.zip"
    browser = output / f"cvit-speech-{version}-browser.zip"
    weights = output / f"cvit-speech-{version}-models.zip"
    subprocess.run(["git", "archive", "--format=zip", "-o", source, "HEAD"], cwd=ROOT, check=True)
    scratch = ROOT / ".local/tmp"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch) as tmp:
        work = Path(tmp)
        with ZipFile(source) as archive:
            archive.extractall(work)
        assets = work / ".local/assets"
        assets.mkdir(parents=True)
        models = set()
        lock = json.loads((work / "upstream.lock.json").read_text())
        for entry in lock["files"]:
            if entry["kind"] == "model":
                path = destination(entry)
                verify(path.read_bytes(), entry)
                shutil.copyfile(path, assets / path.name)
                models.add("assets/" + path.name)
        subprocess.run([sys.executable, "tools/build.py", "--reader-only"], cwd=work, check=True)
        package = "cvit-speech-reader.zip"
        with ZipFile(artifacts / package) as local, ZipFile(work / ".local/artifacts" / package) as clean:
            names = set(clean.namelist())
            if names != set(local.namelist()) or not models <= names:
                raise ValueError("Package inventory mismatch")
            manifest = clean.read("model-manifest.mjs")
            with ZipFile(browser, "w", ZIP_DEFLATED) as sdk, ZipFile(weights, "w", ZIP_DEFLATED) as data:
                for name in sorted(names):
                    if name.endswith("/"):
                        continue
                    content = clean.read(name)
                    if content != local.read(name) or "decoder" in name or "audiobook" in name:
                        raise ValueError(f"Unexpected package member: {name}")
                    if name in models:
                        if hashlib.sha256(content).hexdigest().encode() not in manifest:
                            raise ValueError(f"Model digest mismatch: {name}")
                        data.writestr(name, content)
                    else:
                        if name == "package.json":
                            manifest = json.loads(content)
                            manifest.pop("private")
                            manifest.update({
                                "description": "Local Ukrainian and English speech recognition, dictation and timed captions with WebAssembly",
                                "repository": {"type": "git", "url": "git+https://github.com/ost4k/cvit-speech.git"},
                                "publishConfig": {"access": "public"},
                                "peerDependencies": {"mediabunny": "^1.66.8"},
                                "peerDependenciesMeta": {"mediabunny": {"optional": True}},
                            })
                            manifest["exports"]["."] = "./local-speech.mjs"
                            manifest["exports"]["./streaming"] = "./streaming.mjs"
                            content = json.dumps(manifest, indent=2).encode() + b"\n"
                        sdk.writestr(name, content)
                        if name.startswith("licenses/") or name in {"LICENSE", "THIRD_PARTY_NOTICES.md"}:
                            data.writestr(name, content)
                sdk.write(work / "app/streaming.mjs", "streaming.mjs")
                sdk.write(work / "docs/SDK.md", "README.md")
                sdk.write(work / "docs/INTEGRATION.md", "INTEGRATION.md")
                for name in ("dictation.html", "dictation.mjs"):
                    sdk.write(work / "examples/dictation" / name, name)
    with (output / "SHA256SUMS").open("w", encoding="ascii", newline="\n") as checks:
        for path in (source, browser, weights):
            print(hashlib.sha256(path.read_bytes()).hexdigest(), path.name, sep="  ", file=checks)
    print(output)


if __name__ == "__main__":
    main()
