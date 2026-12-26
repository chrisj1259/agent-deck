#!/usr/bin/env python3
"""Hands one task to Codex, Gemini (Antigravity), Claude or Pi (a local model), and prints the answer.

  python3 ask.py codex|gemini|claude|pi --brief FILE [--cwd DIR] [--read DIR] [--write DIR|auto]
  python3 ask.py <the same one> --brief FILE --run-dir DIR      the next round of that conversation
  python3 ask.py codex|gemini|claude|pi --brief FILE --no-files    a question that needs no files

Without --write the helper cannot change files. With it, it writes only in that folder (Codex also in the
system's temporary folders), which must be outside the project; `auto` makes one in ~/.agentstrip/out. Connectors, MCP servers and the user's own hooks and rules are off,
except that Antigravity has no switch for the hooks of its plugins. Pi runs a model on this computer, through
the server in Pi's models.json, and never writes.

With --no-files the helper starts in an empty folder, its only one to read, and Codex also gets no tool that reads files
and none of the environment. The conversation stays that way.

Exit codes: 0 answered, 1 failed, 2 wrong use, 6 the program is missing.
Each conversation keeps its briefs, events and answers in ~/.agentstrip/runs, in the shape agentstrip reads.
The way each program is held back is adapted from Council, see LICENSE-COUNCIL.
"""
import argparse
import ipaddress
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

HOME = Path.home() / ".agentstrip"
WINDOWS = os.name == "nt"
GUEST = "AGENTSTRIP_GUEST"
PROGRAMS = {"codex": "codex", "gemini": "agy", "claude": "claude", "pi": "pi"}
CODEX_OFF = ("apps", "plugins", "hooks", "multi_agent", "computer_use", "browser_use")
# Codex tools that open local files, off with --no-files.
CODEX_FILE_TOOLS = ("shell_tool", "view_image", "image_generation")
# Codex's `:minimal` alone is too little for git, Python and Node.
SYSTEM = ("/System", "/Library", "/Applications", "/opt", "/usr", "/bin", "/sbin", "/private/etc", "/private/var/db", "/private/var/select")
# In the home folder, and readable to Codex so that it can build and test.
HOME_TOOLS = (".nvm", ".pyenv", ".rustup", ".cargo/bin", ".cargo/registry", ".volta", ".bun", ".local/bin", "Library/Python")


class Failed(Exception):
    def __init__(self, text, code=1):
        super().__init__(text)
        self.code = code


# ---- Shared with openrouter.py and free.py ----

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


def refuse_guest():
    if os.environ.get(GUEST):
        sys.exit("You are a helper yourself, so you cannot start another one. Do the task, or say what is missing.")


def catch_stops():
    stops = [getattr(signal, name) for name in ("SIGTERM", "SIGINT", "SIGHUP") if hasattr(signal, name)]

    def on_signal(*_):
        # A second signal must not break the tidying up.
        for sig in stops:
            signal.signal(sig, signal.SIG_IGN)
        raise Failed("It was stopped")
    for sig in stops:
        signal.signal(sig, on_signal)


def new_name(seat, brief):
    # The strip finds the run by this name: `guestsOf` and `isRunOf` in hooks/logic.ts cut it the same way.
    slug = re.sub(r"^-|-$", "", re.sub(r"[^a-z0-9]+", "-", re.sub(r"\.[^.]*$", "", brief.name).lower()))[:40]
    return time.strftime("%Y%m%d"), f"{time.strftime('%H%M%S')}-{seat}-{slug}-{secrets.token_hex(2)}"


def drop_brief(brief):
    """The strip's own agents (hooks/register.tsx) leave their task here for the launcher, which now has its copy."""
    if brief.parent == HOME / "briefs":
        brief.unlink(missing_ok=True)


def write_meta(run_dir, meta):
    # In one step, so the strip never reads half a file.
    part = run_dir / "meta.json.part"
    part.write_text(json.dumps(meta, indent=1), encoding="utf-8")
    part.replace(run_dir / "meta.json")


def end(proc):
    """Ends the helper and the commands it started."""
    if WINDOWS:
        if proc.poll() is None:
            subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True)
            proc.kill()
        proc.wait()
        return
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


def watch(cmd, cwd, env, run_dir, timeout, n=1, stdin=None):
    with open(stdin or run_dir / f"r{n}-brief.md", "rb") as brief, open(run_dir / f"r{n}-events.jsonl", "wb") as out, \
            open(run_dir / f"r{n}-stderr.log", "wb") as err:
        proc = subprocess.Popen(cmd, cwd=cwd, stdin=brief, stdout=out, stderr=err, env={**env, GUEST: "1"},
                                start_new_session=True)
        try:
            (run_dir / "round.lock").write_text(str(proc.pid), encoding="utf-8")
            code = proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            raise Failed(f"It took longer than {timeout} seconds and was ended") from None
        finally:
            end(proc)
    return code


def events(run_dir, n=1):
    found = []
    for line in (run_dir / f"r{n}-events.jsonl").read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if isinstance(event, dict):
            found.append(event)
    return found


# ---- Folders ----

def plain(path):
    return str(Path(path).resolve()).replace("\\", "/")


def folded(path):
    """For comparing only: Mac and Windows disks ignore letter case, and `resolve` keeps what was typed."""
    return Path(str(Path(path).resolve()).casefold())


def overlaps(a, b):
    a, b = folded(a), folded(b)
    return a == b or a in b.parents or b in a.parents


def trusted():
    """The folders Antigravity treats as its own workspaces: it writes anywhere in them, whatever the rules say."""
    try:
        saved = json.loads((Path.home() / ".gemini/antigravity-cli/settings.json").read_text(encoding="utf-8"))
        return [folded(t) for t in saved.get("trustedWorkspaces") or []]
    except (OSError, ValueError, AttributeError, TypeError):
        return []


def project_of(path, workspaces=()):
    """The outermost git repository or workspace around a folder, or the folder itself."""
    path = Path(path).resolve()
    around = [p for p in (path, *path.parents) if (p / ".git").exists() or folded(p) in workspaces]
    return around[-1] if around else path


def write_folder(a, meta, run_dir):
    """The folder this round may write in. Refused here, before it exists, when the helper could reach the project from it."""
    folder = Path(meta.get("auto_write") or HOME / "out" / "-".join(new_name(a.seat, a.brief))) if a.write == "auto" else Path(a.write).expanduser()
    workspaces = trusted() if a.seat == "gemini" else []
    for d in (run_dir, *meta["read"]):
        if overlaps(folder, d if d == run_dir else project_of(d, workspaces)):
            raise Failed(f"The write folder {folder} is not apart from {d}. Use --write auto, or a git worktree outside the project", 2)
    if a.seat == "gemini" and ((project_of(folder) / ".git").exists() or folded(project_of(folder, workspaces)) in workspaces):
        raise Failed(f"Gemini cannot be held to {folder}, because it is inside a git repository or a trusted workspace. "
                     "Use --write auto and copy the result in", 2)
    folder.mkdir(parents=True, exist_ok=True)
    if a.write == "auto":
        meta["auto_write"] = str(folder)
    if plain(folder) not in meta["wrote"]:
        meta["wrote"].append(plain(folder))
    return plain(folder)


# ---- The programs: how each is started, and what it reports ----

def program(seat):
    found = shutil.which(PROGRAMS[seat])
    if not found:
        raise Failed(f"{PROGRAMS[seat]} is not installed", 6)
    if WINDOWS and Path(found).suffix.lower() != ".exe":
        # npm puts a script in front of the program, and cmd.exe would read special characters in the arguments.
        package = Path(found).parent / "node_modules" / {"codex": "@openai/codex", "claude": "@anthropic-ai/claude-code"}.get(seat, "-")
        native, script = package / "bin" / f"{seat}.exe", package / ("bin/codex.js" if seat == "codex" else "cli.js")
        if native.is_file():
            return [str(native)]
        if script.is_file() and shutil.which("node"):
            return [shutil.which("node"), str(script)]
        raise Failed(f"{found} cannot be started safely. Put the program's own .exe on PATH", 6)
    return [found]


def codex_settings():
    """The user's model choices. The rest of their settings is ignored, so these are passed on by hand."""
    try:
        text = (Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "config.toml").read_text(encoding="utf-8")
    except OSError:
        return {}
    top, *tables = re.split(r"^\s*\[", text, flags=re.M)
    windows = next((t for t in tables if t.startswith("windows]")), "")
    value = r"""^\s*(\w+)\s*=\s*["']([^"'\n]*)["']"""
    return {**dict(re.findall(value, top, re.M)), "windows": dict(re.findall(value, windows, re.M)).get("sandbox")}


def codex_fence(a, meta, cwd):
    """What Codex's commands may touch: the system, the tools and the given folders. All else is closed.

    A `deny` on the home folder would be shorter, but it also hides the way to a worktree's project, and git stops there."""
    text, home = lambda value: json.dumps(value, ensure_ascii=False), Path.home()  # TOML has no surrogate pairs.
    rules = {":minimal": "read", **{d: "read" for d in SYSTEM}}
    rules.update({plain(home / d): "read" for d in HOME_TOOLS if (home / d).is_dir()})
    for d in dict.fromkeys([*meta["read"], cwd]):
        rules[d] = "read"
        if (Path(d) / ".git").is_file():  # A worktree keeps its history in the main project.
            found = subprocess.run(["git", "-C", d, "rev-parse", "--path-format=absolute", "--git-common-dir"], capture_output=True, text=True)
            if not found.returncode:
                rules[plain(found.stdout.strip())] = "read"
    if a.write:
        # What is in .git, .codex and .agents can start programs later, outside the sandbox.
        rules.update({":tmpdir": "write", ":slash_tmp": "write", cwd: "write", **{f"{cwd}/{d}": "read" for d in (".git", ".codex", ".agents")}})
    return ('default_permissions="fence"', f"permissions.fence.network.enabled={text(a.network)}",
            "permissions.fence.filesystem={" + ",".join(f"{text(k)}={text(v)}" for k, v in rules.items()) + "}")


def codex(a, meta, run_dir, n, cwd):
    for folder in {Path(cwd), Path(meta["cwd"])}:
        for d in (folder, *folder.parents):
            if d != Path.home() and (d / ".codex/config.toml").is_file():
                raise Failed(f"{d} has its own Codex settings, which may start tools that cannot be switched off here. Use another helper", 2)
    saved, text = codex_settings(), json.dumps  # A JSON string is a TOML string too.
    meta["model"] = meta["model"] or saved.get("model")
    effort, sandbox = a.effort or saved.get("model_reasoning_effort"), "workspace-write" if a.write else "read-only"
    blind = meta.get("no_files")
    cmd = [*program("codex"), "exec", *(["resume", meta["session"]] if meta["session"] else ["-C", cwd]),
           "--json", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "-o", str(run_dir / f"r{n}-answer.md")]
    # `resume` has no -s, and would fall back to another sandbox.
    # shortcut: on Windows Codex can still read every file, until the fence is tested there.
    limits = (f"sandbox_mode={text(sandbox)}", "sandbox_workspace_write.writable_roots=[]",
              f"sandbox_workspace_write.network_access={text(a.network)}") if WINDOWS else codex_fence(a, meta, cwd)
    # Newer models get `spawn_agent` despite `--disable multi_agent`. A conversation that began with it still lists it
    # after this, but the call is refused.
    for value in ("agents.enabled=false", *limits, 'approval_policy="never"', f'shell_environment_policy.inherit={text("none" if blind else "core")}',
                  *(['web_search="live"'] if blind else []),
                  # Git stops at a ~/.gitconfig that it may not read.
                  f'shell_environment_policy.set={{{GUEST}="1"{"" if WINDOWS else ",GIT_CONFIG_GLOBAL=" + text(os.devnull)}}}',
                  *([f"service_tier={text(saved['service_tier'])}"] if saved.get("service_tier") else []),
                  *([f"windows.sandbox={text(saved['windows'])}"] if WINDOWS and saved.get("windows") else [])):
        cmd += ["-c", value]
    for feature in (*CODEX_OFF, *(CODEX_FILE_TOOLS if blind else ())):
        cmd += ["--disable", feature]
    return cmd + (["-m", meta["model"]] if meta["model"] else []) + (["--effort", effort] if effort else []) + ["-"]


def codex_result(run_dir, n):
    got, problem, unstarted = {}, "", 0
    for event in events(run_dir, n):
        kind, item = event.get("type"), event.get("item") or {}
        if kind == "thread.started":
            got["session"] = event.get("thread_id")
        elif kind == "turn.completed":
            got["usage"] = event.get("usage") or {}
        elif kind == "turn.failed":
            problem = (event.get("error") or {}).get("message") or "Codex did not finish"
        elif kind == "error":
            problem = event.get("message") or problem
        elif kind == "item.completed" and item.get("type") == "command_execution":
            unstarted += (item.get("exit_code") or 0) < 0  # Its sandbox could not start it, as over SSH on Windows.
    if unstarted:
        got["note"] = f"{unstarted} of its commands could not start"
    if "usage" not in got:  # An error before a finished turn was only a retry.
        got["problem"] = problem or "Codex did not finish"
    return got


def gemini(a, meta, run_dir, n, cwd):
    run, reads = plain(run_dir), [*meta["read"], *meta["wrote"]]
    allow = [f"read_file({d})" for d in (*reads, run)]
    # A rule that denies beats every rule that allows. Its own sandbox for commands can be left by asking, so it gets no commands.
    deny = ["mcp(*)", "command(*)", "execute_url(*)", "download_url(*)"]
    if a.write:
        allow.append(f"write_file({cwd})")
        # A folder this conversation read earlier stays its workspace, where it could otherwise write.
        deny += ["read_url(*)", f"write_file({run})", *(f"write_file({plain(project_of(d, trusted()))})" for d in reads if d != cwd)]
        can = f"You may create and change files only in {cwd}. Do not search the web or start other agents. End with what you made and where."
    else:
        allow.append("read_url(*)")
        deny.append("write_file(*)")
        can = "You cannot change files. You may search the web."
    rules = run_dir / f"r{n}-settings.json"
    rules.write_text(json.dumps({"permissions": {"allow": allow, "deny": list(dict.fromkeys(deny))}}, indent=1), encoding="utf-8")
    # It takes no prompt on standard input, and Windows cuts a long one, so it opens the brief itself.
    prompt = (f"Read the brief at {run}/r{n}-brief.md with read_file and follow it. {can} You cannot run commands, list folders or "
              f"search in files: open files by their path, only in these folders: {', '.join([*reads, run])}. A long file may take "
              "several reads. If a call is refused, say so and go on. Do not ask questions, make plans or artifacts, start a swarm, or "
              "load skills. Put the whole answer in your last message, as Markdown.")
    return [*program("gemini"), *(["--model", meta["model"]] if meta["model"] else []), *(["--effort", a.effort] if a.effort else []),
            "--disable-slash-commands", "--mode", "accept-edits", "--settings", str(rules), "--output-format", "stream-json",
            *(["--conversation", meta["session"]] if meta["session"] else []), "-p", prompt]


def gemini_result(run_dir, n):
    got = {"problem": "Antigravity gave no result"}
    refused = 0
    for event in events(run_dir, n):
        step = event.get("step_update") or {}
        refused += bool(step.get("tool_name") and step.get("state") == "ERROR")
        if event.get("event") == "init":
            got["model"] = (event.get("init") or {}).get("model")
        elif event.get("event") == "result":
            end_ = event.get("result") or {}
            got.update(session=end_.get("conversation_id"), usage=end_.get("usage"), problem="")
            if end_.get("status") != "SUCCESS" or end_.get("error"):
                got["problem"] = end_.get("error") or f"Antigravity ended with {end_.get('status')}"
            elif end_.get("response"):
                (run_dir / f"r{n}-answer.md").write_text(end_["response"], encoding="utf-8")
    if refused:
        got["note"] = f"{refused} of its tool calls failed or were refused"
    return got


def claude(a, meta, run_dir, n, cwd):
    def rule(folder):  # /Users/x as //Users/x, and C:/x as //c/x
        return re.sub(r"^([A-Za-z]):", lambda m: f"/{m[1].lower()}", folder) if WINDOWS else folder
    allow = ["WebSearch", "WebFetch", *(f"Read(/{rule(d)}/**)" for d in (*meta["read"], *meta["wrote"], plain(run_dir)))]
    tools = "Read,Glob,Grep,WebSearch,WebFetch"
    if a.write:
        tools += ",Edit,Write"
        allow += [f"Edit(/{rule(cwd)}/**)", f"Write(/{rule(cwd)}/**)"]
    rules = run_dir / f"r{n}-settings.json"
    rules.write_text(json.dumps({"permissions": {"allow": allow}, "disableAllHooks": True}, indent=1), encoding="utf-8")
    return [*program("claude"), "-p", "--output-format", "json", "--tools", tools, "--strict-mcp-config", "--setting-sources", "",
            "--settings", str(rules), "--permission-mode", "dontAsk", *(["--model", meta["model"]] if meta["model"] else []),
            *(["--effort", a.effort] if a.effort else []), *(["--resume", meta["session"]] if meta["session"] else [])]


def claude_result(run_dir, n):
    end_ = next((e for e in events(run_dir, n) if e.get("type") == "result"), None)
    if not end_:
        return {"problem": "Claude gave no result"}
    got = {"session": end_.get("session_id"), "usage": end_.get("usage"), "model": ", ".join(end_.get("modelUsage") or {})}
    if end_.get("is_error") or end_.get("subtype") != "success":
        got["problem"] = str(end_.get("result") or end_.get("subtype"))[:500]
    elif end_.get("result"):
        (run_dir / f"r{n}-answer.md").write_text(end_["result"], encoding="utf-8")
    return got


def pi_home():
    return Path(os.environ.get("PI_CODING_AGENT_DIR") or Path.home() / ".pi/agent")


def pi_settings(home):
    try:
        saved = json.loads((home / "settings.json").read_text(encoding="utf-8"))
        return saved if isinstance(saved, dict) else {}
    except (OSError, ValueError):
        return {}


def pi_model(wanted):
    """The provider, model and server address Pi would use for a local model, and nothing outside this computer."""
    if sys.platform != "darwin":
        raise Failed("Local models need macOS for now", 2)
    home = pi_home()
    try:
        providers = json.loads((home / "models.json").read_text(encoding="utf-8"))["providers"]
        if not isinstance(providers, dict):
            raise TypeError
    except (OSError, ValueError, KeyError, TypeError):
        raise Failed(f"Pi's models.json is missing or unreadable at {home / 'models.json'}. "
                     "Add the model server to Pi's models.json", 2) from None
    settings = pi_settings(home)
    default = settings.get("defaultProvider")
    order = ([default] if default in providers else []) + [n for n in providers if n != default]
    if wanted:
        prefix, slash, rest = str(wanted).partition("/")
        if slash and prefix in providers:
            order, target = [prefix], rest
        else:
            target = str(wanted)
    else:
        target = settings.get("defaultModel")
        if not target:
            raise Failed(f"Pi's settings.json names no default model at {home / 'settings.json'}. "
                         "Add the model server to Pi's models.json, or pass --model", 2)
        target = str(target)
    found = None
    for name in order:
        provider = providers.get(name)
        if not isinstance(provider, dict):
            continue
        for m in provider.get("models") or []:
            if isinstance(m, dict) and str(m.get("id")) == target:
                # Pi prefers a model's own address to its provider's.
                found = name, provider, str(m.get("baseUrl") or provider.get("baseUrl") or "")
                break
        if found:
            break
    if not found:
        usable = []
        for provider in providers.values():
            for m in provider.get("models") or [] if isinstance(provider, dict) else []:
                try:
                    if isinstance(m, dict) and m.get("id") and is_here(urlsplit(str(m.get("baseUrl") or provider.get("baseUrl") or "")).hostname):
                        usable.append(str(m["id"]))
                except ValueError:
                    pass  # An address that is none.
        usable = list(dict.fromkeys(usable))
        raise Failed(f"Pi has no model {target}" + (f". Usable local ids: {', '.join(usable)}" if usable else ""), 2)
    name, provider, url = found
    try:
        parts = urlsplit(url)
        host = parts.hostname
    except ValueError:
        parts, host = None, None
    if not host:
        raise Failed(f"Pi's provider {name} has no usable baseUrl in models.json", 2)
    if not is_here(host):
        raise Failed(f"The pi seat only runs models on this computer. {name} is on {host}", 2)
    return name, provider, target, parts


def pi(a, meta, run_dir, n, cwd):
    home, started = pi_home(), program("pi")
    # A follow-up stays with its provider: another one may list the same id.
    kept = meta.get("provider") if meta["session"] and not a.model else None
    name, provider, model, parts = pi_model(f"{kept}/{meta['model']}" if kept else meta["model"])
    config = run_dir / "pi"
    config.mkdir(parents=True, exist_ok=True)
    (config / "models.json").write_text(json.dumps({"providers": {name: provider}}, indent=1), encoding="utf-8")
    link = config / "bin"
    if (home / "bin").exists() and not link.exists() and not link.is_symlink():
        os.symlink(str(home / "bin"), str(link))
    meta["provider"], meta["model"] = name, model
    thinking = a.effort or pi_settings(home).get("defaultThinkingLevel")
    port = parts.port or (443 if parts.scheme == "https" else 80)
    # Without the second line a command could have macOS start an app outside the sandbox, as `open` does.
    profile = ("(version 1)(allow default)(deny file-write*)"
               "(deny mach-lookup)(deny appleevent-send)(deny job-creation)"
               f"(allow file-write* (subpath {json.dumps(str(config.resolve()))}) (literal \"/dev/null\") (literal \"/dev/tty\"))"
               "(deny network*)"
               f"(allow network-outbound (remote ip \"localhost:{port}\"))")
    return ["/usr/bin/env", f"PI_CODING_AGENT_DIR={config}", "NO_PROXY=*", "no_proxy=*",
            "/usr/bin/sandbox-exec", "-p", profile, *started,
            "-p", "--mode", "json", "--offline", "--no-mcp", "--no-extensions", "--no-skills",
            "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-approve",
            *(["--no-tools"] if meta.get("no_files") else ["--tools", "read,bash,grep,find,ls"]),
            "--model", f"{name}/{model}",
            *(["--thinking", thinking] if thinking else []),
            *(["--session", meta["session"]] if meta["session"] else [])]


def pi_result(run_dir, n):
    got, last = {}, None
    used = {"input_tokens": 0, "cached_input_tokens": 0, "output_tokens": 0}
    for event in events(run_dir, n):
        kind = event.get("type")
        if kind == "session" and "session" not in got:
            got["session"] = event.get("id")
        elif kind == "message_end":
            message = event.get("message") or {}
            if message.get("role") != "assistant":
                continue
            last = message
            usage = message.get("usage") or {}
            cache = usage.get("cacheRead") or 0
            used["input_tokens"] += (usage.get("input") or 0) + cache + (usage.get("cacheWrite") or 0)
            used["cached_input_tokens"] += cache
            used["output_tokens"] += usage.get("output") or 0
    if last is None:
        got["problem"] = "Pi gave no result"
        return got
    got["usage"] = used
    text = "".join(part.get("text") or "" for part in last.get("content") or [] if isinstance(part, dict) and part.get("type") == "text")
    if text:
        (run_dir / f"r{n}-answer.md").write_text(text, encoding="utf-8")
    stop = last.get("stopReason")
    if stop in ("error", "aborted"):
        said = last.get("errorMessage") or ("Pi was aborted" if stop == "aborted" else "Pi ended with an error")
        got["problem"] = (f"The model server does not answer and must be started. Pi said: {said}"
                          if said.startswith("Connection error") else said)
    elif stop == "length" and text:
        got["note"] = "The answer was cut off"
    return got


SEATS = {"codex": (codex, codex_result), "gemini": (gemini, gemini_result), "claude": (claude, claude_result), "pi": (pi, pi_result)}


def play(a, meta, run_dir):
    """One round. Gives its record, which the strip reads, and the exit code."""
    n, began, code = len(meta["rounds"]) + 1, time.time(), 0
    done = {"round": n, "ok": False, "error": None, "usage": None, "wrote": None}
    command, result = SEATS[a.seat]
    try:
        shutil.copyfile(a.brief, run_dir / f"r{n}-brief.md")
        drop_brief(a.brief)
        cwd = done["wrote"] = write_folder(a, meta, run_dir) if a.write else None
        cwd = cwd or meta["cwd"]
        cmd = command(a, meta, run_dir, n, cwd)
        write_meta(run_dir, meta)  # What it may touch is on record before it starts.
        status = watch(cmd, cwd, os.environ, run_dir, a.timeout, n, os.devnull if a.seat == "gemini" else None)
        got = result(run_dir, n)
        meta["session"], meta["model"] = got.get("session") or meta["session"], got.get("model") or meta["model"]
        done.update(usage=got.get("usage"), note=got.get("note"))
        if status in (-signal.SIGTERM, 128 + signal.SIGTERM):
            raise Failed("It was stopped")
        answer = run_dir / f"r{n}-answer.md"
        if got.get("problem") or status or not answer.is_file() or not answer.read_text(encoding="utf-8", errors="replace").strip():
            last = (run_dir / f"r{n}-stderr.log").read_text(encoding="utf-8", errors="replace").strip().splitlines()[-1:]
            raise Failed(got.get("problem") or (f"It ended with code {status}: {''.join(last)}" if status else "It gave no answer"))
        done["ok"] = True
    except Failed as err:
        done["error"], code = str(err), err.code
    except Exception as err:
        done["error"] = f"The launcher broke: {type(err).__name__}"
        raise
    finally:
        (run_dir / "pi/models.json").unlink(missing_ok=True)
        done.update(model=meta["model"], seconds=round(time.time() - began, 1))
        meta["rounds"].append(done)
        write_meta(run_dir, meta)
    return done, code


def main():
    ap = argparse.ArgumentParser(description="Hand one task to an agent of another company, or continue with it.")
    ap.add_argument("seat", choices=SEATS)
    ap.add_argument("--brief", required=True, type=Path, help="a file with the task")
    ap.add_argument("--run-dir", type=Path, help="continue this conversation; the folder is named at the end of each answer")
    ap.add_argument("--cwd", type=Path, help="the project folder it reads")
    ap.add_argument("--read", action="append", default=[], type=Path, help="one more folder it may read")
    ap.add_argument("--write", metavar="DIR", help="let it write, only in this folder outside the project; `auto` makes one")
    ap.add_argument("--no-files", action="store_true", help="a question that needs no files: it starts in an empty folder")
    ap.add_argument("--network", action="store_true", help="codex with --write only: let its commands use the network")
    ap.add_argument("--model")
    ap.add_argument("--effort")
    ap.add_argument("--timeout", default=1800, type=int, help="seconds before the round is ended")
    a = ap.parse_args()
    refuse_guest()
    if not a.brief.is_file() or not a.brief.read_text(encoding="utf-8", errors="replace").strip():
        ap.error("--brief must be a file with text in it")
    if a.seat == "pi" and sys.platform != "darwin":
        ap.error("local models need macOS for now")
    if a.seat == "pi" and a.write:
        ap.error("the pi seat cannot write; it cannot be given --write")
    if a.no_files and (a.cwd or a.read or a.write or a.network):
        ap.error("--no-files cannot go with --cwd, --read, --write or --network")
    if a.network and not (a.write and a.seat == "codex"):
        ap.error("--network is only for codex with --write")
    if a.run_dir and a.cwd:
        ap.error("a conversation keeps its --cwd; use --read for another folder")
    if not all(d.is_dir() for d in (a.cwd or Path.cwd(), *a.read)):
        ap.error("--cwd and --read must be folders")

    catch_stops()
    os.umask(0o077)
    if a.run_dir:
        run_dir = a.run_dir.resolve()
        try:
            meta = json.loads((run_dir / "meta.json").read_text(encoding="utf-8"))
            if meta["seat"] != a.seat or not meta["session"]:
                ap.error(f"that conversation is with {meta['seat']}" if meta["seat"] != a.seat else "that conversation never got going; start a new one")
        except (OSError, ValueError, KeyError, TypeError):
            ap.error(f"{run_dir} holds no conversation of this launcher")
        if meta.get("no_files") and (a.read or a.write):  # --network needs --write.
            ap.error("that conversation is --no-files and stays so; start a new one for --read, --write or --network")
        if a.no_files and not meta.get("no_files"):
            ap.error("that conversation was started with files; start a new one for --no-files")
        meta["model"] = a.model or meta["model"]
    else:
        run_dir = HOME.joinpath("runs", *new_name(a.seat, a.brief))
        run_dir.mkdir(parents=True)
        if a.no_files:
            (run_dir / "empty").mkdir()
        cwd = plain(run_dir / "empty" if a.no_files else a.cwd or Path.cwd())
        meta = {"seat": a.seat, "cwd": cwd, "read": [cwd], "wrote": [], "session": None, "model": a.model, "rounds": [],
                "no_files": a.no_files}
        write_meta(run_dir, meta)
    meta["read"] = list(dict.fromkeys([*meta["read"], *map(plain, a.read)]))

    lock = run_dir / "round.lock"
    try:
        lock.open("x").close()
    except FileExistsError:
        ap.error(f"a round is still going there. If it crashed, delete {lock}")
    try:
        (run_dir / "host.pid").write_text(str(os.getpid()), encoding="utf-8")
        done, code = play(a, meta, run_dir)
    finally:
        for name in ("round.lock", "host.pid"):
            (run_dir / name).unlink(missing_ok=True)
    facts = [f"model: {done['model']}" if done["model"] else "", f"files: {done['wrote']}" if done["wrote"] else "",
             f"note: {done['note']}" if done.get("note") else "", f"run-dir: {run_dir}" if meta["session"] else ""]
    if done["ok"]:
        print((run_dir / f"r{done['round']}-answer.md").read_text(encoding="utf-8", errors="replace").strip())
    else:
        print(f"ask.py: {done['error']}", file=sys.stderr)
    print("\n[" + " | ".join([a.seat, *filter(None, facts)]) + "]")
    return code


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):  # Windows would break on letters outside its own code page.
        stream.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main())
