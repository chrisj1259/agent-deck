#!/usr/bin/env python3
"""Hands one read-only task to a model on OpenRouter, through Codex, and prints the answer.

  python3 openrouter.py --brief FILE --model AUTHOR/MODEL[:VARIANT] [--cwd DIR] [--timeout SECONDS]

The key is OPENROUTER_API_KEY, or the file ~/.agentstrip/openrouter.key. The brief, and the files the model opens, go to
OpenRouter and the model's maker. So its commands read only --cwd (and the system's own files), without its .env files,
write nothing and have no network. Codex adds no AGENTS.md, skills or git details to what it sends.

Exit codes: 0 answered, 1 failed, 2 wrong use, settings, key or model id, 3 OpenRouter cannot be reached, 4 the model
cannot do this, 6 a program is missing or too old. Runs are kept in ~/.agentstrip/runs, in the shape agentstrip reads.
"""
import argparse
import difflib
import http.client
import json
import os
import re
import shutil
import signal
import ssl
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

if os.name == "nt":
    sys.exit("OpenRouter models need macOS for now.")

from ask import HOME, Failed, catch_stops, drop_brief, events, folded, new_name, refuse_guest, watch, write_meta

URL = "https://openrouter.ai/api/v1"
KEY_ENV = "OPENROUTER_API_KEY"
# Codex's own instructions and a few read files already take about 12,000 tokens.
MIN_CONTEXT = 16000
OFF = ("apps", "plugins", "hooks", "multi_agent", "computer_use", "browser_use", "unbounded_connection_retries")
TRACE = b" codex_api::sse::responses: "
# `-s read-only` would let the model read the whole disk. This lets it read the project, and nothing of its .env files.
# Codex itself reads AGENTS.md files and skills outside that sandbox, and would send them along.
SETTINGS = ('default_permissions="router"',
            'permissions.router.filesystem={":minimal"="read",":project_roots"={"."="read","**/.env*"="deny"}}',
            "project_root_markers=[]", "project_doc_max_bytes=0", "skills.include_instructions=false",
            "skills.bundled.enabled=false", "tools.experimental_request_user_input.enabled=false")


def read_key():
    key = os.environ.get(KEY_ENV, "").strip()
    if not key:
        try:
            key = (HOME / "openrouter.key").read_text(encoding="utf-8").strip()
        except FileNotFoundError:
            pass
    if not key:
        raise Failed(f"No OpenRouter key. Save it in {HOME / 'openrouter.key'}, or set {KEY_ENV}", 2)
    return key


def models():
    try:
        # Some Pythons on a Mac come without root certificates; the system keeps a set here.
        trust = ssl.create_default_context()
        if os.path.exists("/etc/ssl/cert.pem"):
            trust.load_verify_locations("/etc/ssl/cert.pem")
        with urllib.request.urlopen(f"{URL}/models", timeout=10, context=trust) as reply:
            return {m["id"]: m for m in json.load(reply)["data"]}
    except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException) as err:
        raise Failed(f"OpenRouter cannot be reached ({getattr(err, 'reason', None) or type(err).__name__})", 3) from None


def look_up(listed, wanted):
    """The list's entry for a model id that can do the work."""
    base = wanted.split("@preset/")[0]
    entry = listed.get(base) or listed.get(re.sub(r":(nitro|floor|online)$", "", base))
    if not entry:
        close = sorted((i for i in listed if base.casefold() in i.casefold()), key=lambda i: (":" in i, i.startswith("~")))
        close = list(dict.fromkeys(close + difflib.get_close_matches(base, listed, 5)))[:5]
        raise Failed(f"OpenRouter has no model {wanted}" + (f". Close ids: {', '.join(close)}" if close else ""), 2)
    if "tools" not in (entry.get("supported_parameters") or []):
        raise Failed(f"{wanted} cannot use tools", 4)
    if (entry.get("context_length") or 0) < MIN_CONTEXT:
        raise Failed(f"{wanted} has a context of {entry.get('context_length')} tokens, and needs {MIN_CONTEXT}", 4)
    return entry


class Trace:
    """Which model answered, the tokens and the cost. Codex drops them, but its trace of the answer stream has them."""

    def __init__(self, run_dir, meta, listed, entry):
        self.log, self.run_dir, self.meta = run_dir / "r1-stderr.log", run_dir, meta
        self.wanted, self.own = meta["model"], {meta["model"], entry["id"], entry.get("canonical_slug")}
        # Variants share a slug; the plain id wins.
        self.ids = {m.get("canonical_slug"): i for i, m in sorted(listed.items(), key=lambda x: ":" not in x[0])}
        self.at, self.cost, self.usage = 0, None, None
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self.follow, daemon=True)
        self.thread.start()

    def follow(self):
        while True:
            stopped = self.stop.wait(1)
            self.read()
            if stopped:
                return

    def read(self):
        try:
            with open(self.log, "rb") as log:
                log.seek(self.at)
                new = log.read()
        except FileNotFoundError:
            return
        new = new[:new.rfind(b"\n") + 1]  # A line still being written waits for the next read.
        self.at += len(new)
        for line in new.split(b"\n"):
            if TRACE not in line:
                continue
            try:
                event = json.loads(line.split(b"SSE event: ", 1)[1])
                if event["type"] not in ("response.completed", "response.incomplete", "response.failed"):
                    continue  # An earlier event with usage would count it twice.
                reply = event["response"]
                if event["type"] == "response.completed" and reply.get("model"):
                    self.answered(reply["model"])
                if reply.get("usage"):
                    self.add(reply["usage"])
            except (IndexError, KeyError, TypeError, ValueError, AttributeError):
                continue

    def add(self, used):
        counts = {"input_tokens": used.get("input_tokens"), "output_tokens": used.get("output_tokens"),
                  "cached_input_tokens": (used.get("input_tokens_details") or {}).get("cached_tokens")}
        self.usage = {k: (self.usage or {}).get(k, 0) + (v or 0) for k, v in counts.items()}
        if used.get("cost") is not None:
            self.cost = (self.cost or 0) + used["cost"]

    def answered(self, name):
        model = self.wanted if name in self.own else self.ids.get(name, name)
        # A name without its maker would cost the row its logo.
        if "/" in model and model != self.meta["model"]:
            self.meta["model"] = model
            write_meta(self.run_dir, self.meta)

    def close(self):
        """The last read, then the answer stream goes from the log."""
        # shortcut: a killed launcher (SIGKILL) leaves the trace on disk, readable by its owner only.
        self.stop.set()
        self.thread.join()
        if self.log.exists():
            part = self.log.with_suffix(".part")
            part.write_bytes(b"".join(x for x in self.log.read_bytes().splitlines(True) if TRACE not in x))
            part.replace(self.log)


def run_codex(codex, run_dir, cwd, url, key, model, context, timeout, provider, sandbox, values, off, env):
    """Starts Codex against OpenRouter and waits for it."""
    text = json.dumps  # A JSON string is a TOML string too.
    name, label, key_env = provider
    table = f'{{name="{label}",base_url={text(url)},wire_api="responses"' + (f',env_key="{key_env}"' if key else "") + "}"
    cmd = [codex, "exec", "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check",
           *sandbox, "-C", str(cwd), "--web-search", "disabled", "-m", model, "-o", str(run_dir / "r1-answer.md")]
    # `agents.enabled`: models in Codex's own list get `spawn_agent` despite `--disable multi_agent`.
    for value in ("agents.enabled=false", 'approval_policy="never"', "analytics.enabled=false", "check_for_update_on_startup=false",
                  'shell_environment_policy.inherit="core"', f'model_provider="{name}"', f"model_providers.{name}={table}",
                  *([f"model_context_window={int(context)}"] if context else []), *values):
        cmd += ["-c", value]
    for feature in (*OFF, *off):
        cmd += ["--disable", feature]
    if key:
        env = {**env, key_env: key}
    # An empty Codex home: no sign-in, no saved settings, and its own logs go when the run ends.
    home = tempfile.mkdtemp(prefix="agentstrip-")
    try:
        env = {**env, "CODEX_HOME": home, "HOME": home}
        return watch(cmd + ["-"], cwd, env, run_dir, timeout)
    finally:
        shutil.rmtree(home, ignore_errors=True)


def result(run_dir, code):
    """The answer and token counts, or why there is none."""
    usage, problem = None, ""
    for event in events(run_dir):
        if event.get("type") == "turn.completed":
            usage = event.get("usage") or {}
        elif event.get("type") == "turn.failed":
            problem = (event.get("error") or {}).get("message") or ""
        elif event.get("type") == "error":
            problem = event.get("message") or problem
    answer_file = run_dir / "r1-answer.md"
    answer = answer_file.read_text(encoding="utf-8", errors="replace").strip() if answer_file.exists() else ""
    if code == 0 and usage is not None and answer:
        return answer, usage
    if code in (-signal.SIGTERM, 128 + signal.SIGTERM):
        raise Failed("It was stopped")
    if code == 2 and "unexpected argument" in (run_dir / "r1-stderr.log").read_text(encoding="utf-8", errors="replace"):
        raise Failed("This Codex is too old for the model. Update it", 6)
    raise Failed(problem or ("The model gave no answer" if code == 0 else f"Codex ended early, with code {code}"))


def explain(err):
    """Codex's words for a refusal, as a plain sentence. The strip shows the first one."""
    text = str(err)
    found = re.search(r"unexpected status (\d{3})[^:]*: (.*?)(?:, url: |$)", text, re.S)
    status, said = found.groups() if found else (None, "")
    if text.startswith("{"):  # A refusal Codex passes on as it came.
        try:
            return Failed(f"OpenRouter refused: {json.loads(text)['error']['message']}", err.code)
        except (ValueError, KeyError, TypeError):
            pass
    if "exceeded retry limit, last status: 429" in text:
        status = "429"
    plain = {"401": "OpenRouter refused the key. Check the one you saved",
             "402": "The OpenRouter account has no credits. Add some at openrouter.ai",
             "403": "OpenRouter or its filters refused this request",
             "404": "No provider serves this model with these settings",
             "429": "OpenRouter is rate limiting this model. Try again later"}.get(status)
    if not plain:
        return err
    return Failed(plain + (f". The server said: {said.strip()}" if said.strip() else ""), 2 if status == "401" else 1)


def main():
    ap = argparse.ArgumentParser(description="Hand one read-only task to a model on OpenRouter.")
    ap.add_argument("--brief", required=True, type=Path, help="a file with the task")
    ap.add_argument("--model", required=True, help="an OpenRouter model id, such as x-ai/grok-4.7")
    ap.add_argument("--cwd", default=Path.cwd(), type=Path, help="the only folder it can read")
    ap.add_argument("--timeout", default=1800, type=int, help="seconds before the run is ended")
    a = ap.parse_args()
    refuse_guest()
    if not a.brief.is_file() or not a.cwd.is_dir():
        ap.error("--brief must be a file and --cwd a folder")

    catch_stops()
    os.umask(0o077)
    run_dir = HOME.joinpath("runs", *new_name("openrouter", a.brief))
    run_dir.mkdir(parents=True)
    (run_dir / "host.pid").write_text(str(os.getpid()), encoding="utf-8")
    meta = {"seat": "openrouter", "cwd": str(a.cwd.resolve()), "model": a.model, "rounds": []}
    write_meta(run_dir, meta)
    done = {"round": 1, "ok": False, "error": None, "usage": None, "cost": None}
    began, exit_code, trace = time.time(), 0, None
    try:
        shutil.copyfile(a.brief, run_dir / "r1-brief.md")
        drop_brief(a.brief)
        cwd, own = folded(a.cwd), folded(HOME)
        if cwd == own or own in cwd.parents or cwd in own.parents:
            raise Failed(f"--cwd must not hold, or lie in, {HOME}: the model could read your keys and runs. "
                         "Give it a project folder", 2)
        key = read_key()
        codex = shutil.which("codex")
        if not codex:
            raise Failed("Codex is not installed. It runs the model, and needs no sign-in for that", 6)
        listed = models()
        entry = look_up(listed, a.model)
        trace = Trace(run_dir, meta, listed, entry)
        try:
            code = run_codex(codex, run_dir, a.cwd.resolve(), URL, key, a.model, entry["context_length"], a.timeout,
                             provider=("openrouter", "OpenRouter", KEY_ENV), sandbox=(), values=SETTINGS,
                             off=("goals", "view_image"),
                             # Codex sends the repository's remote addresses and commit along; its own git must fail.
                             env={**os.environ, "RUST_LOG": "error,codex_api::sse::responses=trace", "GIT_DIR": os.devnull})
        finally:
            # A stop from here on must not leave the answer stream in the log.
            for name in ("SIGTERM", "SIGINT", "SIGHUP"):
                signal.signal(getattr(signal, name), signal.SIG_IGN)
            trace.close()
        try:
            answer, done["usage"] = result(run_dir, code)
        except Failed as err:
            if err.code == 6:
                raise Failed("This Codex is too old for OpenRouter models. Update it", 6) from None
            raise explain(err) from None
        done["ok"] = True
        cost = "" if trace.cost is None else f" cost ${trace.cost:.6f}"
        print(f"{answer}\n\n[OpenRouter model: {meta['model']}]{cost}")
    except Failed as err:
        done["error"], exit_code = str(err), err.code
        print(f"openrouter.py: {err}", file=sys.stderr)
    except Exception as err:
        done["error"], exit_code = f"The launcher broke: {type(err).__name__}", 1
        raise
    finally:
        if trace:
            done["cost"], done["usage"] = trace.cost, done["usage"] or trace.usage
        done.update(model=meta["model"], seconds=round(time.time() - began, 1))
        meta["rounds"].append(done)
        write_meta(run_dir, meta)
        for name in ("round.lock", "host.pid"):
            (run_dir / name).unlink(missing_ok=True)
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
