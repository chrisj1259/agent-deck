#!/usr/bin/env python3
"""Self-check for local.py, with a fake model server and a fake codex. Run: python3 scripts/local_test.py"""
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

LOCAL = Path(__file__).with_name("local.py")
KEY = "test-key-value"
FAKE_CODEX = f"""#!{sys.executable}
import json, os, sys, time
args = sys.argv
brief = sys.stdin.read()
print(json.dumps({{"type": "item.completed", "item": {{"type": "error", "message": "only a warning"}}}}), flush=True)
if "SLOW" in brief: time.sleep(60)
if "FAIL" in brief:
    print(json.dumps({{"type": "turn.failed", "error": {{"message": "model broke"}}}})); sys.exit(1)
open(args[args.index("-o") + 1], "w").write(json.dumps({{"args": args, "key": os.environ.get("AGENT_DECK_LOCAL_KEY"),
    "proxy": os.environ.get("HTTPS_PROXY"), "home": os.environ["CODEX_HOME"]}}))
print(json.dumps({{"type": "turn.completed", "usage": {{"input_tokens": 100, "cached_input_tokens": 10, "output_tokens": 20}}}}))
"""


class Server(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.headers.get("Authorization") != f"Bearer {KEY}":
            return self.send_error(401)
        body = {"data": [{"id": "ready"}, {"id": "asleep"}]} if self.path == "/v1/models" else {"models": [
            {"type": "llm", "key": "ready", "loaded_instances": [{"id": "ready", "config": {"context_length": 32768}}]},
            {"type": "llm", "key": "asleep", "loaded_instances": []}]}
        data = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_):
        pass


def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Server)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp)
        deck = home / ".agent-deck"
        deck.mkdir()
        (home / "bin").mkdir()
        (home / "bin/codex").write_text(FAKE_CODEX)
        (home / "bin/codex").chmod(0o755)
        (home / "key").write_text(KEY + "\n")
        env = {**os.environ, "HOME": tmp, "PATH": f"{home}/bin:/usr/bin:/bin", "HTTPS_PROXY": "http://127.0.0.1:9"}
        good = {"url": f"http://127.0.0.1:{server.server_port}/v1", "key_file": str(home / "key")}

        def start(text="hi", *more, name="My Plan.md", **config):
            (deck / "local.json").write_text(json.dumps({**good, **config}))
            (home / name).write_text(text)
            return subprocess.Popen([sys.executable, str(LOCAL), "--brief", str(home / name), "--cwd", tmp, *more],
                                    env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

        def newest():
            return max((deck / "runs").glob("*/*"), key=lambda p: p.stat().st_birthtime)

        def check(code, says, *args, **config):
            proc = start(*args, **config)
            out, err = proc.communicate(timeout=30)
            assert proc.returncode == code, (proc.returncode, out, err)
            assert says in out + err, (says, out, err)
            assert KEY not in err
            meta = json.loads((newest() / "meta.json").read_text())
            assert len(meta["rounds"]) == 1 and meta["rounds"][0]["ok"] == (code == 0), meta
            assert (code == 0) != bool(meta["rounds"][0]["error"]), meta
            assert not (newest() / "round.lock").exists() and not (newest() / "host.pid").exists()
            return out, meta

        out, meta = check(0, "[local model: ready]")
        assert "-local-my-plan-" in newest().name
        assert meta["model"] == "ready" and meta["rounds"][0]["usage"]["output_tokens"] == 20
        got = json.loads(out.split("\n\n[local")[0])
        assert got["key"] == KEY and got["proxy"] is None and not Path(got["home"]).exists()
        assert "read-only" in got["args"] and "model_context_window=32768" in got["args"] and KEY not in str(got["args"])
        assert not any(KEY in p.read_text() for p in newest().iterdir() if p.name != "r1-answer.md")

        check(3, "server is off", url="http://127.0.0.1:9/v1")
        check(4, "has no model nope", "hi", "--model", "nope")
        check(4, "asleep is not loaded", model="asleep")
        check(1, "refused the API key", key_file=None)
        check(1, "model broke", "FAIL")
        check(1, "longer than 1 seconds", "SLOW", "--timeout", "1")
        for url in ("http://192.0.2.1:1234/v1", "http://127.0.0.1.example.com/v1"):
            check(2, "not this computer", url=url)
        check(2, "must look like", url="file:///v1")
        # Accepted once allowed: it gets past the address check, to a port where nothing answers.
        check(3, "server is off", url="http://0.0.0.0:9/v1", allow_remote=True)

        def wait_for_codex():
            for _ in range(100):
                locks = list((deck / "runs").glob("*/*/round.lock"))
                if locks and locks[0].read_text():
                    return int(locks[0].read_text())
                time.sleep(0.05)
            raise AssertionError("codex never started")

        def is_alive(pid):
            try:
                os.kill(pid, 0)
                return True
            except ProcessLookupError:
                return False

        # The deck's Stop ends Codex's group; a second run meanwhile is refused.
        slow = start("SLOW")
        pid = wait_for_codex()
        assert os.getpgid(pid) == pid
        check(5, "Another local run", name="other.md")
        os.killpg(pid, signal.SIGTERM)
        assert "It was stopped" in slow.communicate(timeout=20)[1] and slow.returncode == 1

        # Claude ending the launcher ends Codex too.
        slow = start("SLOW")
        pid = wait_for_codex()
        slow.terminate()
        slow.communicate(timeout=20)
        assert not is_alive(pid)

        # A killed launcher cannot tidy up, but its lock is free.
        slow = start("SLOW")
        pid = wait_for_codex()
        slow.kill()
        slow.communicate()
        os.killpg(pid, signal.SIGKILL)
        check(0, "[local model: ready]")
    print("local.py: all checks passed")


if __name__ == "__main__":
    main()
