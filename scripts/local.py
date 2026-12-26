#!/usr/bin/env python3
"""Hands one read-only task to a model on this computer: Codex is the agent program, a local server runs the model.

  python3 local.py --brief FILE [--cwd DIR] [--model ID] [--timeout SECONDS]
  python3 local.py --free [--model ID]      takes the model out of memory, if nothing is using it

It finds LM Studio, Ollama or llama.cpp by itself. For the rest there is ~/.agentstrip/local.json, all optional:
  url           the server to use, such as http://127.0.0.1:1234/v1, instead of the ones it finds
  key_file      a file that holds the server's API key; default ~/.agentstrip/local.key, if there is one, for a server on this computer
  model         default: the first loaded model, one that can use tools if possible
  allow_remote  true to accept a url on another computer, or LM Studio with LM Link to one

Exit codes: 0 answered, 1 failed, 2 wrong use or settings, 3 server off, 4 model not ready, 5 another run is going,
6 a program is missing.
Each run keeps its brief, events and answer in ~/.agentstrip/runs, in the shape agentstrip reads.
"""
import argparse
import contextlib
import http.client
import ipaddress
import json
import os
import shutil
import signal
import socket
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

from ask import HOME, Failed, catch_stops, events, new_name, refuse_guest, watch, write_meta

KEY_ENV = "AGENTSTRIP_LOCAL_KEY"
# Codex's own instructions and a few read files already take about 12,000 tokens.
MIN_CONTEXT = 16000
# Each program's command, and its app on a Mac.
APPS = {"LM Studio": ("lms", "LM Studio.app"), "Ollama": ("ollama", "Ollama.app"), "llama.cpp": ("llama-server",)}
OFF = ("apps", "plugins", "hooks", "multi_agent", "computer_use", "browser_use", "unbounded_connection_retries")


def is_here(host):
    """Whether an address is this computer's own: only those can be bound. A name could point anywhere, so it is not."""
    if host == "localhost":
        return True
    try:
        with socket.socket(socket.AF_INET6 if ipaddress.ip_address(host).version == 6 else socket.AF_INET) as probe:
            probe.bind((host, 0))
        return True
    except (OSError, ValueError):
        return False


def settings():
    path = HOME / "local.json"
    try:
        found = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
        url = str(found.get("url") or "").rstrip("/")
        parts = urlsplit(url)
        key_file = Path(found.get("key_file") or HOME / "local.key").expanduser()
        # The usual key is for this computer. Another one gets a key only if the user names its file.
        is_wanted = found.get("key_file") or (key_file.exists() and (not url or is_here(parts.hostname)))
        key = key_file.read_text(encoding="utf-8").strip() if is_wanted else ""
    except (OSError, ValueError, AttributeError, TypeError) as err:
        raise Failed(f"The settings in {path} cannot be used: {type(err).__name__}", 2) from None
    if url and (parts.scheme not in ("http", "https") or not parts.hostname or not parts.path.endswith("/v1")):
        raise Failed(f"The url in {path} must look like http://127.0.0.1:1234/v1", 2)
    if url and not is_here(parts.hostname) and found.get("allow_remote") is not True:
        raise Failed(f"The url in {path} is not this computer. Set allow_remote to true there to accept it", 2)
    return url, key, found.get("model"), found.get("allow_remote") is True


def usual_urls():
    """Where each server listens on this computer. LM Studio and Ollama can be set to another port or address."""
    lm, ollama, scheme = ("127.0.0.1", 1234), ("127.0.0.1", 11434), "http"
    try:
        pointer = Path.home() / ".lmstudio-home-pointer"
        home = Path(pointer.read_text(encoding="utf-8").strip()) if pointer.exists() else Path.home() / ".lmstudio"
        saved = json.loads((home / ".internal/http-server-config.json").read_text(encoding="utf-8"))
        lm = (saved.get("networkInterface") or lm[0], int(saved.get("port") or lm[1]))
    except (OSError, ValueError, AttributeError, TypeError):
        pass  # LM Studio's own file, which may change: its usual address is the next best guess.
    try:
        value = (os.environ.get("OLLAMA_HOST") or "").strip()
        parts = urlsplit(value if "://" in value else f"//{value}")
        scheme = parts.scheme or scheme
        ollama = (parts.hostname or ollama[0], parts.port or {"http": 80, "https": 443}.get(parts.scheme, ollama[1]))
    except ValueError:
        pass
    urls = {}
    for app, (host, port) in (("LM Studio", lm), ("Ollama", ollama), ("llama.cpp", ("127.0.0.1", 8080))):
        host = {"0.0.0.0": "127.0.0.1", "::": "::1"}.get(host, host)
        if is_here(host):  # Never another computer unless local.json names it.
            urls[app] = f"{scheme if app == 'Ollama' else 'http'}://{f'[{host}]' if ':' in host else host}:{port}/v1"
    return urls


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect could lead to another computer, and take the key along."""
    def redirect_request(self, *_):
        return None


def ask(url, key, body=None):
    request = urllib.request.Request(url, headers={"Authorization": f"Bearer {key}"} if key else {},
                                     data=json.dumps(body).encode() if body else None)
    try:
        # No proxy: the server is on this computer or its own network.
        with urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect).open(request, timeout=5) as reply:
            return json.load(reply)
    except urllib.error.HTTPError as err:
        if err.code in (401, 403):
            raise Failed("The model server refused the API key" if key else
                         f"The model server wants an API key. Save it in {HOME / 'local.key'}", 2) from None
        raise Failed(f"The model server answered with error {err.code}") from None
    except OSError:
        raise Failed("The model server is off", 3) from None
    except (ValueError, http.client.HTTPException):
        raise Failed("The model server gave an answer that makes no sense") from None


def lms_path():
    return shutil.which("lms") or shutil.which("lms", path=str(Path.home() / ".lmstudio/bin"))


def is_linked():
    """Whether LM Link is set up: LM Studio then answers here, but another computer may run the model."""
    lms = lms_path()
    if not lms:
        return False
    try:
        out = subprocess.run([lms, "link", "status", "--json"], capture_output=True, text=True, timeout=15).stdout
        return bool(json.loads(out).get("peers"))
    except ValueError:
        return False  # An LM Studio from before LM Link.
    except (OSError, subprocess.TimeoutExpired, AttributeError):
        return True


def models(url, key):
    """The server's kind, its loaded models as (id, context size, can use tools), and the ids of the others."""
    root = url[:-len("/v1")]
    try:
        listed = ask(f"{url}/models", key)["data"] or []
        ids = [m["id"] for m in listed]
        if any(m.get("owned_by") == "llamacpp" for m in listed):
            on = [m["id"] for m in listed if (m.get("status") or {}).get("value", "loaded") == "loaded"]
            sizes = {m["id"]: m.get("context_length") for m in listed}
            if not any("status" in m for m in listed):  # A server with one model gives its size here instead.
                sizes = dict.fromkeys(on, (ask(f"{root}/props", key).get("default_generation_settings") or {}).get("n_ctx"))
            return "llama.cpp", [(i, sizes[i], True) for i in on], [i for i in ids if i not in on]
        for app, path in (("LM Studio", "/api/v1/models"), ("Ollama", "/api/ps")):
            try:
                native = ask(root + path, key)["models"] or []
            except (Failed, KeyError, TypeError):
                continue
            if app == "LM Studio":
                llms = [m for m in native if m.get("type") == "llm"]
                on = [(i["id"], (i.get("config") or {}).get("context_length"),
                       bool((m.get("capabilities") or {}).get("trained_for_tool_use"))) for m in llms for i in m["loaded_instances"]]
                return app, on, [m["key"] for m in llms if not m["loaded_instances"]]
            # Ollama also lists models that run in its cloud, not here.
            cloud = {m["name"] for m in ask(f"{root}/api/tags", key)["models"] or [] if m.get("remote_host")}
            cloud |= {i for i in [*ids, *(m["name"] for m in native)] if i.endswith("cloud")}
            on = [(m["name"], m.get("context_length"), "tools" in (ask(f"{root}/api/show", key, {"model": m["name"]}).get("capabilities") or []))
                  for m in native if m["name"] not in cloud]
            return app, on, [i for i in ids if i not in cloud and i not in [m[0] for m in on]]
    except (KeyError, TypeError, AttributeError):
        raise Failed("The model server gave an answer that makes no sense") from None
    if any(m.get("owned_by") == "organization_owner" for m in listed):  # LM Studio, with the page that tells hidden.
        raise Failed("The model server does not say which models are loaded", 4)
    return "", [(i, None, True) for i in ids], []


def pick(url, key, wanted, allow_remote):
    """The url, key, model and context size to use. Only a loaded model: asking for another can make a server load it unasked."""
    on, asleep, unfit, wrong = [], [], [], []
    for app, at in [("", url)] if url else usual_urls().items():
        # A key is only sent to the server it is for.
        its_key = key if url or app == "LM Studio" else ""
        try:
            kind, ready, rest = models(at, its_key)
        except Failed as err:
            if url or (app == "LM Studio" and err.code == 2):
                wrong.append(err)
            continue
        if app and kind != app:
            continue  # Some other program uses that port.
        if kind == "LM Studio" and ready and not allow_remote and is_linked():
            wrong.append(Failed("LM Link is set up in LM Studio, so another computer may run the model and get the files it reads. "
                                f"To accept that, set allow_remote to true in {HOME / 'local.json'}", 2))
            continue
        for model, size, has_tools in ready:
            if size and size < MIN_CONTEXT:
                unfit.append(f"{model} (context of {size} tokens, needs {MIN_CONTEXT})")
            elif kind == "Ollama" and not has_tools:
                unfit.append(f"{model} (cannot use tools)")
            else:
                on.append((has_tools, at, its_key, model, size))
        asleep += [f"{i} ({kind})" for i in rest]
    fits = [m for m in on if not wanted or m[3] == wanted]
    if fits:
        return max(fits, key=lambda m: m[0])[1:]
    if wrong:
        raise wrong[0]
    if on or asleep or unfit:
        raise Failed(f"{f'{wanted} is not ready' if wanted else 'No model is ready'}. Loaded: {', '.join(m[3] for m in on) or 'none'}. "
                     f"Not loaded: {', '.join(asleep) or 'none'}"
                     + (f". Loaded but not usable: {', '.join(unfit)}" if unfit else ""), 4)
    folders = Path("/Applications"), Path.home() / "Applications"
    here = [app for app, names in APPS.items()
            if any(shutil.which(n) or (Path.home() / ".lmstudio/bin" / n).exists() or any((d / n).exists() for d in folders) for n in names)]
    if not here:
        raise Failed("No local model program is installed. It needs LM Studio, Ollama or llama.cpp", 6)
    raise Failed(f"No local model server with a model is on. Installed: {', '.join(here)}", 3)


@contextlib.contextmanager
def only_run():
    # The system frees this lock when the process ends, however it ends.
    # shortcut: Codex outlives a launcher that is force-killed, without a time limit; have it watched if that turns up.
    with open(HOME / "local.lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Failed("Another local run is still going. Only one runs at a time", 5) from None
        yield


def free(wanted):
    """Takes the model a run would use out of memory. The server stays on. LM Studio's is left alone while at work."""
    url, key, default, allow_remote = settings()
    url, key, model, _ = pick(url, key, wanted or default, allow_remote)
    if not is_here(urlsplit(url).hostname):
        raise Failed("That model runs on another computer, so it takes no memory here", 2)
    kind = models(url, key)[0]
    if kind == "Ollama":  # It does not tell whether a model is at work, but finishes that answer first.
        ask(f"{url[:-len('/v1')]}/api/generate", key, {"model": model, "keep_alive": 0})
    elif kind == "LM Studio":
        lms = lms_path()
        if not lms:
            raise Failed("LM Studio's command lms is missing. Unload the model in LM Studio itself", 6)
        try:
            listed = subprocess.run([lms, "ps", "--json"], capture_output=True, text=True, timeout=15, check=True).stdout
            found = [m for m in json.loads(listed) if m["identifier"] == model]
            # A name that two computers share, or that reads as an option, could unload something else.
            if len(found) != 1 or found[0]["deviceIdentifier"] or model.startswith("-"):
                raise Failed(f"{model} cannot be told apart, or is not loaded on this computer", 4)
            if found[0]["status"] != "idle" or found[0]["queued"]:
                raise Failed(f"{model} is at work for something else. Try again when it is done", 5)
            subprocess.run([lms, "unload", model], capture_output=True, stdin=subprocess.DEVNULL, timeout=60)
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
            raise Failed("LM Studio did not say what is loaded, or did not answer") from None
    else:
        raise Failed(f"{kind or 'This server'} can only free the memory by being closed. Close it where it was started")
    for _ in range(20):  # Only the server itself knows that it is gone.
        if model not in [m[0] for m in models(url, key)[1]]:
            return model
        time.sleep(0.5)
    raise Failed(f"{model} is still in memory. It may be finishing an answer")


def run_codex(codex, run_dir, cwd, url, key, model, context, timeout, provider=("local", "Local", KEY_ENV),
              sandbox=("-s", "read-only"), values=(), off=(), env=None, own_home=False):
    """openrouter.py shares this. It brings its own provider, sandbox, settings and environment, and hides HOME."""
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
    if env is None:  # A local server is never reached through a proxy.
        env = {k: v for k, v in os.environ.items() if not k.lower().endswith("_proxy")}
    if key:
        env = {**env, key_env: key}
    # An empty Codex home: no sign-in, no saved settings, and its own logs go when the run ends.
    home = tempfile.mkdtemp(prefix="agentstrip-")
    try:
        env = {**env, "CODEX_HOME": home, **({"HOME": home} if own_home else {})}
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
        raise Failed("This Codex is too old for local models. Update it", 6)
    raise Failed(problem or ("The model gave no answer" if code == 0 else f"Codex ended early, with code {code}"))


def main():
    ap = argparse.ArgumentParser(description="Hand one read-only task to a local model.")
    what = ap.add_mutually_exclusive_group(required=True)
    what.add_argument("--brief", type=Path, help="a file with the task")
    what.add_argument("--free", action="store_true", help="take the model out of memory instead")
    ap.add_argument("--cwd", default=Path.cwd(), type=Path, help="the folder it works in")
    ap.add_argument("--model", help="a model id as the server lists it")
    ap.add_argument("--timeout", default=1800, type=int, help="seconds before the run is ended")
    a = ap.parse_args()
    refuse_guest()
    if a.free:
        try:
            HOME.mkdir(exist_ok=True)
            with only_run():
                print(f"{free(a.model)} is out of memory")
            return 0
        except Failed as err:
            print(f"local.py: {err}", file=sys.stderr)
            return err.code
    if not a.brief.is_file() or not a.cwd.is_dir():
        ap.error("--brief must be a file and --cwd a folder")

    catch_stops()
    os.umask(0o077)
    run_dir = HOME.joinpath("runs", *new_name("local", a.brief))
    run_dir.mkdir(parents=True)
    (run_dir / "host.pid").write_text(str(os.getpid()), encoding="utf-8")
    meta = {"seat": "local", "cwd": str(a.cwd.resolve()), "model": a.model, "rounds": []}
    write_meta(run_dir, meta)
    done = {"round": 1, "ok": False, "error": None, "usage": None}
    began, exit_code = time.time(), 0
    try:
        shutil.copyfile(a.brief, run_dir / "r1-brief.md")
        with only_run():
            codex = shutil.which("codex")
            if not codex:
                raise Failed("Codex is not installed. It runs the local model, and needs no sign-in for that", 6)
            url, key, default, allow_remote = settings()
            url, key, meta["model"], context = pick(url, key, a.model or default, allow_remote)
            write_meta(run_dir, meta)
            code = run_codex(codex, run_dir, a.cwd.resolve(), url, key, meta["model"], context, a.timeout)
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
