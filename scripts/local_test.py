#!/usr/bin/env python3
"""Self-check for local.py, with fake model servers and a fake codex. Run: python3 scripts/local_test.py"""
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
open(args[args.index("-o") + 1], "w").write(json.dumps({{"args": args, "key": os.environ.get("AGENTSTRIP_LOCAL_KEY"),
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


def fake(pages, to=None):
    """A server without a key that knows only these pages, or sends everything elsewhere."""
    class Pages(Server):
        def do_GET(self):
            if to:
                self.send_response(302)
                self.send_header("Location", to + self.path)
                return self.end_headers()
            if self.path not in pages:
                return self.send_error(404)
            data = json.dumps(pages[self.path]).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        do_POST = do_GET
    server = ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_port}/v1"


def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Server)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp)
        strip = home / ".agentstrip"
        strip.mkdir()
        (home / "bin").mkdir()
        (home / "bin/codex").write_text(FAKE_CODEX)
        (home / "bin/codex").chmod(0o755)
        (home / "key").write_text(KEY + "\n")
        env = {**os.environ, "HOME": tmp, "PATH": f"{home}/bin:/usr/bin:/bin", "HTTPS_PROXY": "http://127.0.0.1:9"}
        good = {"url": f"http://127.0.0.1:{server.server_port}/v1", "key_file": str(home / "key")}

        def start(text="hi", *more, name="My Plan.md", **config):
            (strip / "local.json").write_text(json.dumps({**good, **config}))
            (home / name).write_text(text)
            return subprocess.Popen([sys.executable, str(LOCAL), "--brief", str(home / name), "--cwd", tmp, *more],
                                    env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

        def newest():
            return max((strip / "runs").glob("*/*"), key=lambda p: p.stat().st_birthtime)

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

        def check_code(*config):
            proc = start(**dict(config))
            proc.communicate(timeout=30)
            return proc.returncode

        out, meta = check(0, "[local model: ready]")
        assert "-local-my-plan-" in newest().name
        assert meta["model"] == "ready" and meta["rounds"][0]["usage"]["output_tokens"] == 20
        got = json.loads(out.split("\n\n[local")[0])
        assert got["key"] == KEY and got["proxy"] is None and not Path(got["home"]).exists()
        assert "read-only" in got["args"] and "model_context_window=32768" in got["args"] and "agents.enabled=false" in got["args"] and KEY not in str(got["args"])
        assert not any(KEY in p.read_text() for p in newest().iterdir() if p.name != "r1-answer.md")

        check(3, "server is off", url="http://127.0.0.1:9/v1")
        check(4, "nope is not ready", "hi", "--model", "nope")
        check(4, "asleep is not ready", model="asleep")
        check(2, "wants an API key", key_file=None)
        check(1, "model broke", "FAIL")
        check(1, "longer than 1 seconds", "SLOW", "--timeout", "1")
        for url in ("http://192.0.2.1:1234/v1", "http://127.0.0.1.example.com/v1"):
            check(2, "not this computer", url=url)
        check(2, "must look like", url="file:///v1")
        # Accepted once allowed: it gets past the address check, to an address where nothing answers.
        check(3, "server is off", url="http://192.0.2.1:1234/v1", allow_remote=True)

        # Found without settings: LM Studio by its own file, with the key in the usual place.
        def found_at(port, address="127.0.0.1"):
            (home / ".lmstudio/.internal").mkdir(parents=True, exist_ok=True)
            (home / ".lmstudio/.internal/http-server-config.json").write_text(json.dumps({"port": port, "networkInterface": address}))
        alone = {"url": None, "key_file": None}
        env["OLLAMA_HOST"] = "127.0.0.1:9"
        found_at(server.server_port, "0.0.0.0")
        check(2, "wants an API key", **alone)
        (strip / "local.key").write_text(KEY)
        check(0, "[local model: ready]", **alone)
        # 127.1 leads here, but like any name it counts as another computer, which gets a key only by name.
        other = f"http://127.1:{server.server_port}/v1"
        check(2, "wants an API key", url=other, key_file=None, allow_remote=True)
        check(0, "[local model: ready]", url=other, allow_remote=True)
        found_at(1234, "192.0.2.1")  # Another computer's address is never tried.
        assert check_code(*alone.items()) in (3, 6)

        # Ollama: only a model that runs here, is loaded and has room. The LM Studio key never goes to it.
        def ollama(size, can="tools"):
            names = ["here:latest", "idle:latest", "big:120b-cloud", "far:latest"]
            return fake({"/v1/models": {"data": [{"id": n, "owned_by": "library"} for n in names]},
                         "/api/tags": {"models": [{"name": n, **({"remote_host": "https://ollama.com"} if n[0] == "f" else {})} for n in names]},
                         "/api/show": {"capabilities": ["completion", can]}, "/api/ps": {"models": [{"name": n, "context_length": size} for n in ("big:120b-cloud", "far:latest", "here:latest")]}})
        env["OLLAMA_HOST"] = ollama(32768)[len("http://"):-len("/v1")]
        out, _ = check(0, "[local model: here:latest]", **alone)
        assert json.loads(out.split("\n\n[local")[0])["key"] is None
        env["OLLAMA_HOST"] = ollama(4096)[len("http://"):-len("/v1")]
        check(4, "here:latest (context of 4096 tokens, needs 16000)", **alone)
        check(4, "Not loaded: idle:latest (Ollama).", **alone)
        env["OLLAMA_HOST"] = ollama(32768, "embedding")
        check(4, "here:latest (cannot use tools)", **alone)
        env["OLLAMA_HOST"] = "127.0.0.1:9"

        # LM Link can hand the work to another computer.
        (home / "bin/lms").write_text("#!/bin/sh\necho '{\"peers\": [{}]}'\n")
        (home / "bin/lms").chmod(0o755)
        check(2, "LM Link is set up")
        check(0, "[local model: ready]", allow_remote=True)
        (home / "bin/lms").write_text("#!/bin/sh\necho '{\"peers\": []}'\n")
        check(0, "[local model: ready]")

        # Freeing the memory: only an idle model on this computer, and it counts only once the server says it is gone.
        def free(code, says, unload="true", kind="lm", **more):
            row = {"identifier": "ready", "status": "idle", "queued": 0, "deviceIdentifier": None, **more}
            loaded = {"models": [{"type": "llm", "key": "ready", "loaded_instances": [{"id": "ready", "config": {"context_length": 32768}}]}]}
            pages = {"lm": {"/v1/models": {"data": [{"id": "ready"}]}, "/api/v1/models": loaded},
                     "ollama": {"/v1/models": {"data": [{"id": "ready"}]}, "/api/tags": {"models": [{"name": "ready"}]}, "/api/show": {"capabilities": ["tools"]},
                                "/api/ps": {"models": [{"name": "ready", "context_length": 32768}]}, "/api/generate": {"done": True}},
                     "other": {"/v1/models": {"data": [{"id": "ready"}]}}}[kind]
            (strip / "local.json").write_text(json.dumps({"url": fake(pages)}))
            (home / "bin/lms").write_text(f"""#!/bin/sh
case "$1" in link) echo '{{"peers": []}}';; ps) echo '{json.dumps([row])}';; unload) [ "$2" = ready ] && touch "{home}/gone";; esac
""")
            ran = subprocess.Popen([sys.executable, str(LOCAL), "--free"], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            if unload == "true":  # The server drops the model a moment after it is told to.
                for _ in range(40):
                    if kind == "lm" and (home / "gone").exists():
                        loaded["models"][0]["loaded_instances"] = []
                        break
                    if kind == "ollama" and ran.poll() is None:
                        time.sleep(1.5)
                        pages["/api/ps"]["models"] = []
                        break
                    time.sleep(0.05)
            out = "".join(ran.communicate(timeout=30))
            assert ran.returncode == code and says in out, (ran.returncode, out)
            told = (home / "gone").exists()
            (home / "gone").unlink(missing_ok=True)
            return told
        assert free(0, "ready is out of memory")
        assert not free(5, "at work", unload="", status="generating")
        assert not free(4, "not loaded on this computer", unload="", deviceIdentifier="other-mac")
        assert free(1, "still in memory", unload="")
        free(0, "ready is out of memory", kind="ollama")
        free(1, "being closed", unload="", kind="other")
        (home / "bin/lms").write_text("#!/bin/sh\necho '{\"peers\": []}'\n")

        check(1, "error 302", url=fake({}, to=good["url"][:-len("/v1")]))
        check(4, "does not say which models are loaded", url=fake({"/v1/models": {"data": [{"id": "x", "owned_by": "organization_owner"}]}}))
        router = [{"id": i, "owned_by": "llamacpp", "context_length": n, "status": {"value": v}}
                  for i, n, v in (("tiny", 4096, "loaded"), ("off", 32768, "unloaded"), ("roomy", 32768, "loaded"))]
        check(0, "[local model: roomy]", url=fake({"/v1/models": {"data": router}}))
        check(4, "off (llama.cpp)", "hi", "--model", "off", url=fake({"/v1/models": {"data": router}}))
        (home / "bin/codex").write_text("#!/bin/sh\necho \"error: unexpected argument '--web-search' found\" >&2; exit 2\n")
        check(6, "too old")
        (home / "bin/codex").write_text(FAKE_CODEX)

        # llama.cpp, and a server of another kind that the user names.
        llama = {"/v1/models": {"data": [{"id": "gguf", "owned_by": "llamacpp"}]}, "/props": {"default_generation_settings": {"n_ctx": 20000}}}
        check(0, "model_context_window=20000", url=fake(llama), key_file=None)
        check(0, "[local model: other]", url=fake({"/v1/models": {"data": [{"id": "other"}]}}), key_file=None)

        (home / "bin/codex").rename(home / "bin/away")
        check(6, "Codex is not installed")
        (home / "bin/away").rename(home / "bin/codex")

        def wait_for_codex():
            for _ in range(100):
                locks = list((strip / "runs").glob("*/*/round.lock"))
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

        # The strip's Stop ends Codex's group; a second run meanwhile is refused.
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
