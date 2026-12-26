#!/usr/bin/env python3
"""Self-check for ask.py, with fake programs. Run: python3 scripts/ask_test.py"""
import io
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

ASK = Path(__file__).with_name("ask.py")
WINDOWS = os.name == "nt"
EXE = ".exe" if WINDOWS else ""
# One fake for all of them: it writes down how it was called, then answers in that program's own format.
FAKE = """import json, os, sys, time
args, me, brief = sys.argv[1:], os.path.basename(sys.argv[0]).split(".")[0], sys.stdin.read()
if me == "agy": brief = open(args[-1].split("brief at ")[1].split(" with read_file")[0]).read()
said = json.dumps({"args": args, "cwd": os.getcwd(), "guest": os.environ.get("AGENTSTRIP_GUEST"), "brief": brief})
if "SLOW" in brief: time.sleep(60)
bad = "FAIL" in brief
if me == "codex":
    print(json.dumps({"type": "thread.started", "thread_id": "s1"}))
    if bad: print(json.dumps({"type": "turn.failed", "error": {"message": "quota reached"}})); sys.exit(1)
    open(args[args.index("-o") + 1], "w").write(said)
    for code in (-1, 1, 0) if "BLIND" in brief else (1, 0):
        print(json.dumps({"type": "item.completed", "item": {"type": "command_execution", "exit_code": code}}))
    print(json.dumps({"type": "turn.completed", "usage": {"output_tokens": 20}}))
elif me == "agy":
    print(json.dumps({"event": "init", "init": {"model": "gem"}}))
    print(json.dumps({"event": "step_update", "step_update": {"tool_name": "write_file", "state": "ERROR"}}))
    print(json.dumps({"event": "result", "result": {"conversation_id": "s1", "status": "ERROR" if bad else "SUCCESS",
        "error": "quota reached" if bad else "", "response": "" if bad else said, "usage": {"output_tokens": 20}}}))
elif me == "pi":
    folder = os.environ["PI_CODING_AGENT_DIR"]
    try:
        open(os.path.join(os.getcwd(), "pi-wrote.txt"), "w").write("x")
        wrote = True
    except OSError:
        wrote = False
    import subprocess
    services = bool(subprocess.run(["/usr/bin/lsappinfo", "list"], capture_output=True).stdout)
    report = {"services": services, "args": args, "cwd": os.getcwd(), "guest": os.environ.get("AGENTSTRIP_GUEST"), "brief": brief,
        "pi_dir": folder, "models": json.load(open(os.path.join(folder, "models.json"))),
        "no_proxy": os.environ.get("NO_PROXY"), "bin": os.path.islink(os.path.join(folder, "bin")), "wrote": wrote}
    said = json.dumps(report)
    print(json.dumps({"type": "session", "id": "s1"}), flush=True)
    def turn(stop, content, usage, error=""):
        print(json.dumps({"type": "message_end", "message": {"role": "assistant", "model": "m", "stopReason": stop,
            "errorMessage": error, "content": content, "usage": usage}}), flush=True)
    use = {"input": 100, "output": 20, "cacheRead": 10, "cacheWrite": 5}
    if "RETRY" in brief:
        turn("error", [], {"input": 1, "output": 2, "cacheRead": 0, "cacheWrite": 0}, "Connection error.: bad port")
    if bad:
        turn("error", [{"type": "text", "text": "partial"}], use, "Connection error.: bad port")
    elif "LENGTH" in brief:
        turn("length", [{"type": "text", "text": said}], use)
    else:
        turn("stop", [{"type": "thinking", "text": "thinking"}, {"type": "text", "text": said}], use)
else:
    print(json.dumps({"type": "result", "subtype": "success", "is_error": bad, "session_id": "s1", "result": "quota reached" if bad else said,
        "usage": {"output_tokens": 20}, "modelUsage": {"claude-x": {}}}))
"""


def install(name, folder):
    if WINDOWS:  # ask.py starts only an .exe there. pip brings an empty one that runs the zip stuck to its end.
        import pip
        code = io.BytesIO()
        with zipfile.ZipFile(code, "w") as z:
            z.writestr("__main__.py", FAKE)
        starter = (Path(pip.__file__).parent / "_vendor/distlib/t64.exe").read_bytes()
        (folder / f"{name}.exe").write_bytes(starter + f'#!"{sys.executable}"\r\n'.encode() + code.getvalue())
    else:
        (folder / name).write_text(f"#!{sys.executable}\n{FAKE}")
        (folder / name).chmod(0o755)


def main():
    # The usual place on Windows is inside the real home, whose Codex settings ask.py would find on its way up.
    with tempfile.TemporaryDirectory(dir=os.environ["PUBLIC"] if WINDOWS else None) as tmp:
        home = Path(tmp).resolve()
        project, runs = home / "project", home / ".agentstrip/runs"
        for d in ("bin", "project/.git", "project/sub", "apart", ".codex", "own/.codex", "other/.git", "trusted", ".gemini/antigravity-cli",
                  ".pi/agent/bin"):
            (home / d).mkdir(parents=True)
        (home / ".codex/config.toml").write_text('model = "gpt-x"\nmodel_reasoning_effort = "low"\n[mcp_servers.mail]\nmodel = "no"\n')
        (home / "own/.codex/config.toml").write_text("")
        (home / ".gemini/antigravity-cli/settings.json").write_text(json.dumps({"trustedWorkspaces": [str(home / "Trusted")]}))
        cloud_key = "cloud-secret-key"
        (home / ".pi/agent/models.json").write_text(json.dumps({"providers": {
            "cloud": {"baseUrl": "https://api.example.com/v1", "api": "openai-completions", "apiKey": cloud_key, "models": [{"id": "cloud-model"}]},
            "local": {"baseUrl": "http://127.0.0.1:1234/v1", "api": "openai-completions", "apiKey": "local-key",
                      "models": [{"id": "local-model"}, {"id": "org/model"}, {"id": "far", "baseUrl": "https://api.example.com/v1"}]},
            "second": {"baseUrl": "http://127.0.0.1:1235/v1", "api": "openai-completions", "models": [{"id": "local-model"}]}}}))
        (home / ".pi/agent/settings.json").write_text(json.dumps(
            {"defaultProvider": "local", "defaultModel": "local-model", "defaultThinkingLevel": "medium"}))
        for name in ("codex", "agy", "claude", "pi"):
            install(name, home / "bin")
        env = {k: v for k, v in os.environ.items()
               if k not in ("CODEX_HOME", "AGENTSTRIP_GUEST", "PI_CODING_AGENT_DIR", "NO_PROXY", "no_proxy")}
        system = [os.path.join(os.environ["SYSTEMROOT"], "System32")] if WINDOWS else ["/usr/bin", "/bin"]
        env.update(HOME=str(home), USERPROFILE=str(home), PATH=os.pathsep.join([str(home / "bin"), *system]))

        def start(seat, *more, text="hi", **extra):
            (home / "My Plan.md").write_text(text)
            return subprocess.Popen([sys.executable, str(ASK), seat, "--brief", str(home / "My Plan.md"), *map(str, more)], cwd=project,
                                    env={**env, **extra}, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

        def check(code, says, *args, **more):
            """What the program was told, and its conversation's folder."""
            proc = start(*args, **more)
            out, err = proc.communicate(timeout=30)
            assert proc.returncode == code and says in out + err, (args, proc.returncode, out, err)
            assert not list(runs.glob("*/*/round.lock")) and not list(runs.glob("*/*/host.pid"))
            told = json.loads(out.split("\n\n[")[0]) if code == 0 else {}
            if told.get("args") and "--settings" in told["args"]:
                told.update(json.loads(Path(told["args"][told["args"].index("--settings") + 1]).read_text())["permissions"])
            return told, Path(out.split("run-dir: ")[1].split("]")[0]) if "run-dir: " in out else None

        def fence(told):
            """What Codex may touch, from its arguments."""
            rules = next(x for x in told["args"] if x.startswith("permissions.fence.filesystem="))
            assert 'default_permissions="fence"' in told["args"] and not any("sandbox_mode" in x for x in told["args"])
            return dict(re.findall(r'"([^"]+)"="(\w+)"', rules))

        def last(folder):
            return json.loads((folder / "meta.json").read_text())

        # Reading: no program may write, and each keeps its conversation.
        for seat in ("codex", "gemini", "claude"):
            told, run = check(0, f"[{seat} | model: ", seat)
            assert f"-{seat}-my-plan-" in run.name and told["guest"] == "1" and Path(told["cwd"]) == project and told["brief"] == "hi", told
            assert run.as_posix() in " ".join(told["args"]).replace("\\", "/")  # The strip knows the process by it.
            assert last(run)["rounds"][0]["ok"] and last(run)["rounds"][0]["usage"]["output_tokens"] == 20
            told, again = check(0, "", seat, "--run-dir", run, text="more")
            assert again == run and "s1" in told["args"] and len(last(run)["rounds"]) == 2 and told["brief"] == "more"
            if seat == "codex":
                assert {"--ignore-user-config", "--ignore-rules"} <= set(told["args"])
                if WINDOWS:
                    assert 'sandbox_mode="read-only"' in told["args"]
                else:
                    may = fence(told)
                    assert ":root" not in may and str(home) not in may and may[str(project)] == "read" and "write" not in may.values(), may
                    assert str(home / "apart") not in may and "permissions.fence.network.enabled=false" in told["args"]
                    assert fence(check(0, "", seat, "--read", home / "apart")[0])[str(home / "apart")] == "read"
                assert "agents.enabled=false" in told["args"]
                assert told["args"][told["args"].index("-m") + 1] == "gpt-x" and told["args"][told["args"].index("--effort") + 1] == "low"
            elif seat == "gemini":
                assert {"write_file(*)", "command(*)", "mcp(*)"} <= set(told["deny"]) and "1 of its tool calls" in last(run)["rounds"][1]["note"]
            else:
                assert "Write" not in " ".join(told["args"]) and not any(r.startswith(("Edit", "Write", "Bash")) for r in told["allow"])
            check(1, "quota reached", seat, text="FAIL")
            check(2, "that conversation is with", "claude" if seat == "codex" else "codex", "--run-dir", run)

        # Writing: only in a folder apart from the project.
        for seat in ("codex", "gemini", "claude"):
            told, run = check(0, "| files: ", seat, "--write", "auto")
            out = Path(told["cwd"])
            assert out.parent == home / ".agentstrip/out" and last(run)["wrote"] == [out.as_posix()]
            if seat == "codex":
                if WINDOWS:
                    assert 'sandbox_mode="workspace-write"' in told["args"] and "sandbox_workspace_write.network_access=false" in told["args"]
                else:
                    may = fence(told)
                    assert {k for k, v in may.items() if v == "write"} == {":tmpdir", ":slash_tmp", str(out)}, may
                    assert ":root" not in may and str(home) not in may and may[str(project)] == may[f"{out}/.git"] == "read", may
            elif seat == "gemini":
                assert f"write_file({out.as_posix()})" in told["allow"]
                assert {f"write_file({project.as_posix()})", f"write_file({run.as_posix()})", "command(*)"} <= set(told["deny"])
            else:
                rule = f"/{out.drive[0].lower()}{out.as_posix()[2:]}" if WINDOWS else out
                assert f"Edit(/{rule}/**)" in told["allow"] and "Bash" not in " ".join(told["args"])
            assert check(0, "", seat, "--run-dir", run, "--write", "auto")[0]["cwd"] == told["cwd"]  # The same folder again.
            told, _ = check(0, "", seat, "--run-dir", run)
            assert Path(told["cwd"]) == project  # And back to reading.
            for bad in (project, project / "sub/new", home):
                check(2, "is not apart from", seat, "--write", bad)
            check(2, "is not apart from", seat, "--cwd", project / "sub", "--write", project / "new")
            check(2, "is not apart from", seat, "--read", home / "apart", "--write", home / "apart/new")
            check(2, "is not apart from", seat, "--write", home / "PROJECT/new")  # The same folder to a Mac.
        assert not (project / "sub/new").exists()
        # A worktree or another repository is fine for the two that can be held to it.
        told, _ = check(0, "| files: ", "codex", "--write", home / "other", "--network")
        assert WINDOWS or "permissions.fence.network.enabled=true" in told["args"]
        for bad in ("other/new", "trusted/new", "TRUSTED/new"):
            check(2, "Gemini cannot be held", "gemini", "--write", home / bad)

        check(0, "| note: 1 of its commands could not start |", "codex", text="BLIND")
        assert "note: " not in start("codex").communicate(timeout=30)[0]
        (home / "wt").mkdir()
        assert check(0, "| files: ", "codex", "--write", "~/wt")[0]["cwd"] == str(home / "wt")  # PowerShell passes ~ on as it is.
        check(2, "has its own Codex settings", "codex", "--cwd", home / "own")
        check(2, "--network is only", "codex", "--network")
        check(2, "holds no conversation", "codex", "--run-dir", home / "apart")
        check(2, "text in it", "codex", text=" ")
        check(1, "You are a helper yourself", "codex", AGENTSTRIP_GUEST="1")
        check(1, "longer than 1 seconds", "codex", "--timeout", 1, text="SLOW")
        # No files: an empty folder, and nothing later can loosen it.
        for seat in ("codex", "gemini", "claude"):
            told, run = check(0, "", seat, "--no-files")
            empty = run / "empty"
            assert Path(told["cwd"]) == empty and not list(empty.iterdir())
            assert last(run)["no_files"] is True and last(run)["read"] == [empty.as_posix()]
            for told in (told, check(0, "", seat, "--run-dir", run)[0], check(0, "", seat, "--run-dir", run, "--no-files")[0]):
                assert Path(told["cwd"]) == empty
                if seat == "codex":
                    off = {told["args"][i + 1] for i, x in enumerate(told["args"]) if x == "--disable"}
                    assert {"shell_tool", "view_image", "image_generation"} <= off, off
                    assert {'shell_environment_policy.inherit="none"', 'web_search="live"'} <= set(told["args"])
                    assert 'shell_environment_policy.inherit="core"' not in told["args"]
                    assert WINDOWS or str(project) not in fence(told)
                    assert "agents.enabled=false" in told["args"]
                else:
                    assert not any(project.as_posix() in rule for rule in told["allow"]), told["allow"]
            for flag in (["--read", home / "apart"], ["--write", "auto"], ["--network"]):
                check(2, "--no-files cannot go with", seat, "--no-files", *flag)
                check(2, "--network is only" if flag == ["--network"] else "stays so", seat, "--run-dir", run, *flag)
            check(2, "--no-files cannot go with", seat, "--no-files", "--cwd", project)
        told, run = check(0, "", "codex")
        assert 'shell_environment_policy.inherit="core"' in told["args"] and "shell_tool" not in told["args"]
        check(2, "started with files", "codex", "--run-dir", run, "--no-files")
        old = last(run)
        del old["no_files"]  # As saved before there was such a mode.
        (run / "meta.json").write_text(json.dumps(old))
        check(0, "", "codex", "--run-dir", run)
        check(2, "started with files", "codex", "--run-dir", run, "--no-files")
        # A task of the strip's own agents goes once it is copied; any other brief stays.
        (runs.parent / "briefs").mkdir()
        ours = runs.parent / "briefs/a1-task.md"
        ours.write_text("from the strip")
        told, run = check(0, "", "codex", "--brief", ours)
        assert told["brief"] == "from the strip" and "-codex-a1-task-" in run.name and not ours.exists() and (home / "My Plan.md").exists()
        if sys.platform == "darwin":
            # Pi: local models through Pi's own config, with only the chosen provider and no write access.
            told, run = check(0, "[pi | model: local-model", "pi")
            assert "-pi-my-plan-" in run.name and told["guest"] == "1" and Path(told["cwd"]) == project and told["brief"] == "hi", told
            assert Path(told["pi_dir"]) == run / "pi" and told["bin"] is True and told["no_proxy"] == "*"
            assert told["models"]["providers"].keys() == {"local"} and cloud_key not in json.dumps(told)
            assert told["services"] is False, "a command could reach macOS services, and leave the sandbox through them"
            assert told["wrote"] is False and not (project / "pi-wrote.txt").exists()
            args = told["args"]
            assert args[args.index("--model") + 1] == "local/local-model" and args[args.index("--thinking") + 1] == "medium"
            assert args[args.index("--tools") + 1] == "read,bash,grep,find,ls" and "--session" not in args
            meta = last(run)
            assert meta["session"] == "s1"
            assert meta["rounds"][0]["usage"] == {"input_tokens": 115, "cached_input_tokens": 10, "output_tokens": 20}, meta
            assert not (run / "pi/models.json").exists()
            # Follow-ups keep the session; only the last assistant message decides, and all turns count in usage.
            told, again = check(0, "", "pi", "--run-dir", run, text="more")
            assert again == run and len(last(run)["rounds"]) == 2 and told["brief"] == "more"
            assert told["args"][told["args"].index("--session") + 1] == "s1"
            assert not (run / "pi/models.json").exists()
            told, run = check(0, "[pi | model: org/model", "pi", "--model", "org/model")
            assert told["models"]["providers"].keys() == {"local"} and not (run / "pi/models.json").exists()
            told, run = check(0, "[pi | model: local-model", "pi", text="RETRY")
            assert last(run)["rounds"][0]["usage"] == {"input_tokens": 116, "cached_input_tokens": 10, "output_tokens": 22}
            check(0, "| note: The answer was cut off |", "pi", text="LENGTH")
            # Failures: Pi exits 0, so its events decide; the copied config always goes.
            check(2, "only runs models on this computer", "pi", "--model", "cloud/cloud-model")
            check(2, "only runs models on this computer", "pi", "--model", "far")
            _, run = check(0, "[pi | model: local-model", "pi", "--model", "second/local-model")
            told, _ = check(0, "", "pi", "--run-dir", run)
            assert told["models"]["providers"].keys() == {"second"}, "a follow-up moved to another provider"
            check(2, "Usable local ids: local-model, org/model\n", "pi", "--model", "nope")
            check(2, "Add the model server to Pi's models.json", "pi", PI_CODING_AGENT_DIR=str(home / "no-pi"))
            before = len(list(runs.glob("*/*")))
            check(2, "pi seat cannot write", "pi", "--write", "auto")
            assert len(list(runs.glob("*/*"))) == before
            told, run = check(1, "does not answer and must be started", "pi", text="FAIL")
            assert run is not None and not (run / "pi/models.json").exists()
            told, run = check(0, "", "pi", "--no-files")
            assert "--no-tools" in told["args"] and "--tools" not in told["args"]
            assert Path(told["cwd"]) == run / "empty" and last(run)["no_files"] is True and not (run / "pi/models.json").exists()

            def wait_for_pi():
                for _ in range(200):
                    locks = list(runs.glob("*/*/round.lock"))
                    if locks and locks[0].read_text():
                        return locks[0].parent, int(locks[0].read_text())
                    time.sleep(0.05)
                raise AssertionError("pi never started")

            slow = start("pi", text="SLOW")
            run, pid = wait_for_pi()
            assert (run / "pi/models.json").exists() and os.getpgid(pid) == pid
            os.killpg(pid, signal.SIGTERM)
            out, err = slow.communicate(timeout=20)
            assert slow.returncode == 1 and "It was stopped" in err, (slow.returncode, out, err)
            assert not (run / "pi/models.json").exists()
        else:
            check(2, "local models need macOS", "pi")

        (home / f"bin/agy{EXE}").unlink()
        check(6, "agy is not installed", "gemini")

        def wait_for_codex():
            for _ in range(100):
                pid = next((p.read_text() for p in runs.glob("*/*/round.lock")), "")
                if pid:
                    return int(pid)
                time.sleep(0.05)
            raise AssertionError("codex never started")

        # The strip's Stop ends the helper's group; Claude ending the launcher ends the helper too.
        slow = start("codex", text="SLOW")
        pid = wait_for_codex()
        if WINDOWS:  # No signals there: Stop is a taskkill, and a launcher that is ended cannot end its helper.
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], check=True, capture_output=True)
            assert "Codex did not finish" in slow.communicate(timeout=20)[1] and slow.returncode == 1
        else:
            assert os.getpgid(pid) == pid
            os.killpg(pid, signal.SIGTERM)
            assert "It was stopped" in slow.communicate(timeout=20)[1] and slow.returncode == 1
            slow = start("codex", text="SLOW")
            pid = wait_for_codex()
            slow.terminate()
            slow.communicate(timeout=20)
            try:
                os.kill(pid, 0)
                raise AssertionError("codex outlived its launcher")
            except ProcessLookupError:
                pass
    for skill in ASK.parents[1].glob("skills/*/SKILL.md"):  # A colon there breaks the YAML for every agent but Claude.
        about = next(line for line in skill.read_text(encoding="utf-8").splitlines() if line.startswith("description: "))
        assert ": " not in about[len("description: "):], skill
    print("ask.py: all checks passed")


if __name__ == "__main__":
    main()
