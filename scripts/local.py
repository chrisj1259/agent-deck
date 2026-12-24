#!/usr/bin/env python3
"""Hands one read-only task to a model on this computer: Codex is the agent program, LM Studio runs the model.

  python3 local.py --brief FILE [--cwd DIR] [--model ID] [--timeout SECONDS]

Settings, all optional, in ~/.agent-deck/local.json:
  url           default http://127.0.0.1:1234/v1
  key_file      a file that holds the server's API key
  model         default: the first loaded model
  allow_remote  true to accept a url that is not this computer's loopback address

Exit codes: 0 answered, 1 failed, 2 wrong use or settings, 3 server off, 4 model not ready, 5 another run is going.
Each run keeps its brief, events and answer in ~/.agent-deck/runs, in the shape Agent Deck reads.
"""
import argparse
import ipaddress
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

if os.name == "nt":
    sys.exit("Local models need macOS for now.")
import fcntl

HOME = Path.home() / ".agent-deck"
KEY_ENV = "AGENT_DECK_LOCAL_KEY"
OFF = ("apps", "plugins", "hooks", "multi_agent", "computer_use", "browser_use", "unbounded_connection_retries")


class Failed(Exception):
    def __init__(self, text, code=1):
        super().__init__(text)
        self.code = code


def is_loopback(host):
    try:
        return host == "localhost" or ipaddress.ip_address(host or "").is_loopback
    except ValueError:
        return False


def settings():
    path = HOME / "local.json"
    try:
        found = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
        url = str(found.get("url") or "http://127.0.0.1:1234/v1").rstrip("/")
        parts = urlsplit(url)
        key_file = found.get("key_file")
        key = Path(key_file).expanduser().read_text(encoding="utf-8").strip() if key_file else ""
    except (OSError, ValueError, AttributeError, TypeError) as err:
        raise Failed(f"The settings in {path} cannot be used: {type(err).__name__}", 2) from None
    if parts.scheme not in ("http", "https") or not parts.hostname or not parts.path.endswith("/v1"):
        raise Failed(f"The url in {path} must look like http://127.0.0.1:1234/v1", 2)
    if not is_loopback(parts.hostname) and found.get("allow_remote") is not True:
        raise Failed(f"The url in {path} is not this computer. Set allow_remote to true there to accept it", 2)
    return url, key, found.get("model")


def ask(url, key):
    request = urllib.request.Request(url, headers={"Authorization": f"Bearer {key}"} if key else {})
    try:
        # No proxy: the server is on this computer or its own network.
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=5) as reply:
            return json.load(reply)
    except urllib.error.HTTPError as err:
        why = "refused the API key" if err.code in (401, 403) else f"answered with error {err.code}"
        raise Failed(f"The model server {why}") from None
    except OSError:
        raise Failed("LM Studio's server is off", 3) from None
    except ValueError:
        raise Failed("The model server gave an answer that is not LM Studio's") from None


def pick(url, key, wanted):
    """The model to use and its context size. Only a loaded one: a request for another makes LM Studio load it unasked."""
    try:
        listed = [m["id"] for m in ask(f"{url}/models", key)["data"]]
        native = ask(f"{url[:-len('/v1')]}/api/v1/models", key)["models"]
        loaded = {i["id"]: (i.get("config") or {}).get("context_length")
                  for m in native if m.get("type") == "llm" for i in m["loaded_instances"]}
    except (KeyError, TypeError, AttributeError):
        raise Failed("The model server gave an answer that is not LM Studio's") from None
    ready = [m for m in listed if m in loaded]
    model = wanted or next(iter(ready), None)
    if model in ready:
        return model, loaded[model]
    what = "No model is loaded" if not model else f"{model} is not loaded" if model in listed else f"The server has no model {model}"
    raise Failed(f"{what}. Loaded: {', '.join(ready) or 'none'}. On the server: {', '.join(listed) or 'none'}", 4)


def write_meta(run_dir, meta):
    # In one step, so the deck never reads half a file.
    part = run_dir / "meta.json.part"
    part.write_text(json.dumps(meta, indent=1), encoding="utf-8")
    part.replace(run_dir / "meta.json")


def end(proc):
    """Ends Codex and the commands it started."""
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(proc.pid, sig)
        except (ProcessLookupError, PermissionError):  # macOS says the latter for one that just ended.
            break
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
    proc.wait()


def run_codex(run_dir, cwd, url, key, model, context, timeout):
    codex = shutil.which("codex")
    if not codex:
        raise Failed("Codex is not installed. It is the program that runs the local model", 2)
    text = json.dumps  # A JSON string is a TOML string too.
    provider = f'{{name="Local",base_url={text(url)},wire_api="responses"' + (f',env_key="{KEY_ENV}"' if key else "") + "}"
    cmd = [codex, "exec", "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check",
           "-s", "read-only", "-C", str(cwd), "--web-search", "disabled", "-m", model, "-o", str(run_dir / "r1-answer.md")]
    for value in ('approval_policy="never"', "analytics.enabled=false", "check_for_update_on_startup=false",
                  'shell_environment_policy.inherit="core"', 'model_provider="local"', f"model_providers.local={provider}",
                  *([f"model_context_window={int(context)}"] if context else [])):
        cmd += ["-c", value]
    for feature in OFF:
        cmd += ["--disable", feature]
    env = {k: v for k, v in os.environ.items() if not k.lower().endswith("_proxy")}
    if key:
        env[KEY_ENV] = key
    # An empty Codex home: no sign-in, no saved settings, and its own logs go when the run ends.
    home = tempfile.mkdtemp(prefix="agent-deck-")
    try:
        return watch(cmd + ["-"], cwd, {**env, "CODEX_HOME": home}, run_dir, timeout)
    finally:
        shutil.rmtree(home, ignore_errors=True)


def watch(cmd, cwd, env, run_dir, timeout):
    with open(run_dir / "r1-brief.md", "rb") as brief, open(run_dir / "r1-events.jsonl", "wb") as out, \
            open(run_dir / "r1-stderr.log", "wb") as err:
        proc = subprocess.Popen(cmd, cwd=cwd, stdin=brief, stdout=out, stderr=err, env=env, start_new_session=True)
        try:
            (run_dir / "round.lock").write_text(str(proc.pid), encoding="utf-8")
            code = proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            raise Failed(f"It took longer than {timeout} seconds and was ended") from None
        finally:
            end(proc)
    return code


def result(run_dir, code):
    """The answer and token counts, or why there is none."""
    usage, problem = None, ""
    for line in (run_dir / "r1-events.jsonl").read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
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
    raise Failed(problem or ("The model gave no answer" if code == 0 else f"Codex ended early, with code {code}"))


def main():
    ap = argparse.ArgumentParser(description="Hand one read-only task to a local model.")
    ap.add_argument("--brief", required=True, type=Path, help="a file with the task")
    ap.add_argument("--cwd", default=Path.cwd(), type=Path, help="the folder it works in")
    ap.add_argument("--model", help="a model id as the server lists it")
    ap.add_argument("--timeout", default=1800, type=int, help="seconds before the run is ended")
    a = ap.parse_args()
    if not a.brief.is_file() or not a.cwd.is_dir():
        ap.error("--brief must be a file and --cwd a folder")

    stops = (signal.SIGTERM, signal.SIGINT, signal.SIGHUP)

    def on_signal(*_):
        # A second signal must not break the tidying up.
        for sig in stops:
            signal.signal(sig, signal.SIG_IGN)
        raise Failed("It was stopped")
    for sig in stops:
        signal.signal(sig, on_signal)

    os.umask(0o077)
    # The deck finds the run by this name: `guestsOf` and `isRunOf` in hooks/logic.ts cut it the same way.
    slug = re.sub(r"^-|-$", "", re.sub(r"[^a-z0-9]+", "-", re.sub(r"\.[^.]*$", "", a.brief.name).lower()))[:40]
    run_dir = HOME / "runs" / time.strftime("%Y%m%d") / f"{time.strftime('%H%M%S')}-local-{slug}-{secrets.token_hex(2)}"
    run_dir.mkdir(parents=True)
    (run_dir / "host.pid").write_text(str(os.getpid()), encoding="utf-8")
    meta = {"seat": "local", "cwd": str(a.cwd.resolve()), "model": a.model, "rounds": []}
    write_meta(run_dir, meta)
    done = {"round": 1, "ok": False, "error": None, "usage": None}
    began, exit_code = time.time(), 0
    try:
        shutil.copyfile(a.brief, run_dir / "r1-brief.md")
        # The system frees this lock when the process ends, however it ends.
        with open(HOME / "local.lock", "w") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Failed("Another local run is still going. Only one runs at a time", 5) from None
            url, key, default = settings()
            meta["model"], context = pick(url, key, a.model or default)
            write_meta(run_dir, meta)
            code = run_codex(run_dir, a.cwd.resolve(), url, key, meta["model"], context, a.timeout)
        answer, done["usage"] = result(run_dir, code)
        done["ok"] = True
        print(f"{answer}\n\n[local model: {meta['model']}]")
    except Failed as err:
        done["error"], exit_code = str(err), err.code
        print(f"local.py: {err}", file=sys.stderr)
    except Exception as err:
        done["error"], exit_code = f"The launcher broke: {type(err).__name__}", 1
        raise
    finally:
        done.update(model=meta["model"], seconds=round(time.time() - began, 1))
        meta["rounds"].append(done)
        write_meta(run_dir, meta)
        for name in ("round.lock", "host.pid"):
            (run_dir / name).unlink(missing_ok=True)
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
