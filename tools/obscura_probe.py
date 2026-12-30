"""Run a localhost-only capability probe through an installed Obscura stdio MCP."""

import argparse
import json
from pathlib import Path
import queue
import subprocess
import threading
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True)
    parser.add_argument("--origin", default="http://127.0.0.1:18765")
    args = parser.parse_args()
    origin = urlsplit(args.origin)
    if origin.scheme != 'http' or origin.hostname != '127.0.0.1' or not origin.port or origin.username or origin.password:
        raise SystemExit("Probe is restricted to a task-owned loopback origin")
    folder = ROOT / ".local/reports"
    folder.mkdir(parents=True, exist_ok=True)
    log = ROOT / ".local/logs/obscura-mcp-stderr.log"
    records = []
    replies = queue.Queue()
    with log.open("wb") as stderr:
        process = subprocess.Popen([args.binary, "mcp", "--allow-private-network"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=stderr, creationflags=subprocess.CREATE_NO_WINDOW)

        def read():
            for line in process.stdout:
                try:
                    replies.put(json.loads(line))
                except ValueError:
                    replies.put({"unexpectedStdout": line.decode(errors="replace")[:1000]})

        threading.Thread(target=read, daemon=True).start()

        def request(method, params):
            number = len(records) + 1
            process.stdin.write((json.dumps({"jsonrpc": "2.0", "id": number, "method": method, "params": params}) + "\n").encode())
            process.stdin.flush()
            while True:
                reply = replies.get(timeout=45)
                if reply.get("id") == number:
                    records.append({"method": method, "params": params, "reply": reply})
                    return reply.get("result", reply)

        try:
            initialized = request("initialize", {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "slovocvit-speech-local-qualification", "version": "0.0.1"}})
            process.stdin.write(b'{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
            process.stdin.flush()
            listing = request("tools/list", {})
            tools = {tool["name"]: tool for tool in listing.get("tools", [])}
            print(json.dumps({"initialize": initialized, "schemas": {name: tools.get(name) for name in ["browser_navigate", "browser_evaluate", "browser_click", "browser_snapshot", "browser_network_requests", "browser_console_messages"]}}, ensure_ascii=False, indent=2))
            if "browser_navigate" in tools:
                print(json.dumps(request("tools/call", {"name": "browser_navigate", "arguments": {"url": args.origin}}), ensure_ascii=False))
                schema = tools["browser_evaluate"]["inputSchema"]["properties"]
                key = next((key for key in ["expression", "script", "code"] if key in schema), None)
                if key:
                    expression = "JSON.stringify({url:location.href,title:document.title,Worker:typeof Worker,WebAssembly:typeof WebAssembly,DecompressionStream:typeof DecompressionStream,AudioContext:typeof AudioContext,OfflineAudioContext:typeof OfflineAudioContext,caches:typeof caches,cryptoSubtle:typeof crypto?.subtle,loadButton:!!document.getElementById('load'),status:document.getElementById('status')?.textContent})"
                    print(json.dumps(request("tools/call", {"name": "browser_evaluate", "arguments": {key: expression}}), ensure_ascii=False))
                print(json.dumps(request("tools/call", {"name": "browser_click", "arguments": {"selector": "#load"}}), ensure_ascii=False))
                if "browser_wait_for_function" in tools:
                    print(json.dumps(request("tools/call", {"name": "browser_wait_for_function", "arguments": {"function": "document.getElementById('model-status').textContent.startsWith('Model ready') || !document.getElementById('load').disabled", "timeout": 15000}}), ensure_ascii=False))
                print(json.dumps(request("tools/call", {"name": "browser_snapshot", "arguments": {"max_chars": 1800}}), ensure_ascii=False))
                print(json.dumps(request("tools/call", {"name": "browser_console_messages", "arguments": {}}), ensure_ascii=False))
                print(json.dumps(request("tools/call", {"name": "browser_network_requests", "arguments": {}}), ensure_ascii=False))
        finally:
            (folder / "obscura-mcp-probe.json").write_text(json.dumps(records, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            process.terminate()
            process.wait(timeout=10)


if __name__ == "__main__":
    main()
