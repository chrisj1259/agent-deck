#!/usr/bin/env python3
"""Self-check for openrouter.py: the real Codex against a fake OpenRouter here. Run: python3 scripts/openrouter_test.py"""
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
KEY = "sk-or-fake-test-key"
STREAMED = "streamed-answer-mark"


def model(name, tools=True, context=200000, slug=None):
    return {"id": name, "canonical_slug": slug or name, "context_length": context,
            "supported_parameters": ["tools"] if tools else ["temperature"]}


MODELS = [model("openrouter/auto", context=2000000), model("maker/real", slug="maker/real-20260101"),
          model("maker/real:batch", slug="maker/real-20260101"), model("x-ai/grok-9"), model("x-ai/grok-8"),
          model("maker/mute", tools=False), model("maker/small", context=8000), model("maker/broke")]


class Server(BaseHTTPRequestHandler):
    seen, command, gate, leaked = [], "true", None, []

    def log_message(self, *_):
        pass

    def reply(self, code, kind, data):
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != "/api/v1/models":
            Server.leaked.append(self.path)
        self.reply(200, "application/json", json.dumps({"data": MODELS}).encode())

    def do_POST(self):
        raw = self.rfile.read(int(self.headers["content-length"])).decode()
        body = json.loads(raw)
        Server.seen.append((str(self.headers), raw))
        if body["model"] == "maker/broke":
            return self.reply(402, "application/json", json.dumps({"error": {"code": 402, "message": "mock says pay"}}).encode())
        second = any(i.get("type") == "function_call_output" for i in body["input"])
        if second and Server.gate:
            Server.gate.wait(60)
        if second:
            item = {"type": "message", "role": "assistant", "id": "msg_1", "status": "completed",
                    "content": [{"type": "output_text", "text": STREAMED, "annotations": []}]}
        else:
            item = {"type": "function_call", "id": "fc_1", "call_id": "c1", "name": "exec_command", "status": "completed",
                    "arguments": json.dumps({"cmd": Server.command})}
        response = {"id": "gen-1", "model": "maker/real-20260101", "status": "completed", "output": [item],
                    "usage": {"input_tokens": 10, "input_tokens_details": {"cached_tokens": 4}, "output_tokens": 2,
                              "total_tokens": 12, "cost": 0.00025}}
        events = [{"type": "response.created", "response": {**response, "status": "in_progress", "output": [], "usage": None}},
                  {"type": "response.output_text.delta", "output_index": 0, "content_index": 0, "item_id": "msg_1",
                   "delta": STREAMED if second else ""},
                  {"type": "response.output_item.done", "output_index": 0, "item": item},
                  {"type": "response.completed", "response": response}]
        try:
            self.reply(200, "text/event-stream",
                       "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events).encode())
        except BrokenPipeError:
            pass


def check_words():
    sys.path.insert(0, str(SCRIPTS))
    from openrouter import Failed, explain
    for text, says in (("unexpected status 401 Unauthorized: no, url: http://x", "refused the key. Check the one you saved. The server said: no"),
                       ("unexpected status 403 Forbidden: flagged, url: http://x", "filters refused this request"),
                       ("unexpected status 404 Not Found: none, url: http://x", "No provider serves"),
                       ("exceeded retry limit, last status: 429 Too Many Requests.", "rate limiting"),
                       ('{"error": {"code": 400, "message": "bad thing"}}', "OpenRouter refused: bad thing"),
                       ("model broke", "model broke")):
        assert says in str(explain(Failed(text))), (text, str(explain(Failed(text))))


def main():
    check_words()
    codex = shutil.which("codex")
    if not codex:
        print("openrouter.py: Codex is not installed, so nothing was checked")
        return
    server = ThreadingHTTPServer(("127.0.0.1", 0), Server)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/api/v1"
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp).resolve()
        home, repo = tmp / "home", tmp / "repo"
        cwd, strip = repo / "project", home / ".agentstrip"
        files = {repo / "outside.txt": "OUTSIDE-MARK", repo / "SIBLING-NAME-MARK": "", repo / "AGENTS.md": "PARENT-AGENTS-MARK",
                 cwd / "inside.txt": "INSIDE-MARK", cwd / ".env": "ENV-MARK", cwd / "deep/.env.local": "NESTED-ENV-MARK",
                 home / "private.txt": "HOME-MARK", strip / "openrouter.key": KEY + "\n",
                 home / ".agents/skills/HOME-SKILL-MARK/SKILL.md": "---\nname: HOME-SKILL-MARK\ndescription: d\n---\n",
                 repo / ".agents/skills/REPO-SKILL-MARK/SKILL.md": "---\nname: REPO-SKILL-MARK\ndescription: d\n---\n"}
        for path, text in files.items():
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
        for args in (["init", "-q"], ["remote", "add", "origin", "https://example.invalid/REMOTE-MARK.git"],
                     ["-c", "user.name=x", "-c", "user.email=x@x", "commit", "-q", "--allow-empty", "-m", "c"]):
            subprocess.run(["git", "-C", str(repo), *args], check=True)
        commit = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
        env = {k: v for k, v in os.environ.items()
               if not k.lower().endswith("_proxy") and k not in ("OPENROUTER_API_KEY", "AGENTSTRIP_GUEST")}
        env.update(HOME=str(home), NO_PROXY="127.0.0.1")
        brief = tmp / "My Task.md"
        brief.write_text("hi")

        def start(name, folder=cwd, **more):
            code = (f"import sys; sys.path.insert(0, {str(SCRIPTS)!r}); import openrouter; openrouter.URL = {url!r}; "
                    "sys.exit(openrouter.main())")
            return subprocess.Popen([sys.executable, "-c", code, "--brief", str(brief), "--cwd", str(folder), "--model", name],
                                    env={**env, **more}, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

        def newest():
            return max((strip / "runs").glob("*/*"), key=lambda p: p.stat().st_birthtime)

        def finish(proc, code, says):
            out, err = proc.communicate(timeout=90)
            assert proc.returncode == code, (proc.returncode, out, err)
            assert says in out + err, (says, out, err)
            run = newest()
            meta = json.loads((run / "meta.json").read_text())
            assert meta["seat"] == "openrouter" and len(meta["rounds"]) == 1, meta
            assert meta["rounds"][0]["ok"] == (code == 0) and bool(meta["rounds"][0]["error"]) == (code != 0), meta
            assert not (run / "round.lock").exists() and not (run / "host.pid").exists()
            assert KEY not in out + err and not any(KEY.encode() in p.read_bytes() for p in run.iterdir())
            log = run / "r1-stderr.log"
            assert not log.exists() or not any(x in log.read_text() for x in ("SSE event", STREAMED, "sse::responses"))
            return out, meta, run

        def wait_for_model(name):
            for _ in range(600):
                runs = list((strip / "runs").glob("*/*/meta.json"))
                if runs and json.loads(newest().joinpath("meta.json").read_text())["model"] == name:
                    return
                time.sleep(0.05)
            raise AssertionError("meta.json was not updated during the run")

        # Another model answers for the router, and the strip learns it while the run goes on.
        Server.command = "; ".join((
            "cat inside.txt", "cat ../outside.txt", f"cat {home}/private.txt", f"cat {strip}/openrouter.key",
            "cat .env", "cat deep/.env.local", "echo x > written.txt", f"curl -s -m 3 --noproxy '*' {url}/leak",
            "env", "ps eww -A", "ls ..", "sleep 2", "echo DONE-MARK"))
        Server.gate = threading.Event()
        proc = start("openrouter/auto")
        wait_for_model("maker/real")
        assert proc.poll() is None and (newest() / "round.lock").exists()
        Server.gate.set()
        out, meta, run = finish(proc, 0, "[OpenRouter model: maker/real] cost $0.000500")
        assert out.startswith(STREAMED) and "-openrouter-my-task-" in run.name
        assert meta["model"] == "maker/real" == meta["rounds"][0]["model"] and meta["rounds"][0]["cost"] == 0.0005, meta
        assert meta["rounds"][0]["usage"]["output_tokens"] == 4, meta
        ran = next(i["output"] for i in json.loads(Server.seen[-1][1])["input"] if i.get("type") == "function_call_output")
        assert "INSIDE-MARK" in ran and "DONE-MARK" in ran, ran
        for mark in ("OUTSIDE-MARK", "HOME-MARK", KEY, "ENV-MARK", "SIBLING-NAME-MARK"):
            assert mark not in ran, (mark, ran)
        assert not (cwd / "written.txt").exists() and not Server.leaked, (ran, Server.leaked)
        # Nothing from outside the folder goes along with the brief either.
        sent = "".join(head + body for head, body in Server.seen)
        for mark in ("PARENT-AGENTS-MARK", "HOME-SKILL-MARK", "REPO-SKILL-MARK", "REMOTE-MARK", "OUTSIDE-MARK", "HOME-MARK", commit):
            assert mark not in sent, mark
        assert f"Bearer {KEY}" in Server.seen[0][0]
        if os.environ.get("SHOW"):
            print(Server.seen[-1][0]); print(re.findall(r"<environment_context>.{0,600}", Server.seen[-1][1]))

        # A model asked for by name keeps that name when its dated one answers. The environment's key wins too.
        Server.command, Server.gate = "true", None
        finish(start("maker/real:nitro", OPENROUTER_API_KEY=KEY), 0, "[OpenRouter model: maker/real:nitro]")

        # The strip's Stop: what was used is kept, and the answer stream still leaves the log.
        Server.gate = threading.Event()
        proc = start("openrouter/auto")
        wait_for_model("maker/real")
        proc.send_signal(signal.SIGTERM)
        _, meta, _ = finish(proc, 1, "It was stopped")
        assert meta["rounds"][0]["cost"] == 0.00025 and meta["rounds"][0]["usage"]["input_tokens"] == 10, meta
        Server.gate.set()
        Server.gate = None

        finish(start("grok"), 2, "Close ids: x-ai/grok-9, x-ai/grok-8")
        finish(start("maker/mute"), 4, "cannot use tools")
        finish(start("maker/small@preset/mine"), 4, "needs 16000")
        finish(start("maker/broke"), 1, "has no credits. Add some at openrouter.ai. The server said: mock says pay")
        for folder in (home, tmp, strip / "runs"):
            finish(start("maker/real", folder), 2, "must not hold, or lie in")
        (strip / "openrouter.key").unlink()
        finish(start("maker/real"), 2, "No OpenRouter key")
        finish(start("maker/real", OPENROUTER_API_KEY=KEY, PATH="/nowhere"), 6, "Codex is not installed")
        url = "http://127.0.0.1:9/api/v1"
        finish(start("maker/real", OPENROUTER_API_KEY=KEY), 3, "cannot be reached")
    print("openrouter.py: all checks passed")


if __name__ == "__main__":
    main()
