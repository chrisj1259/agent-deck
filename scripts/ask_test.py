#!/usr/bin/env python3
"""Self-check for ask.py, with fake programs. Run: python3 scripts/ask_test.py"""
import io
import json
import os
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
# One fake for all three: it writes down how it was called, then answers in that program's own format.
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
        for d in ("bin", "project/.git", "project/sub", "apart", ".codex", "own/.codex", "other/.git", "trusted", ".gemini/antigravity-cli"):
            (home / d).mkdir(parents=True)
        (home / ".codex/config.toml").write_text('model = "gpt-x"\nmodel_reasoning_effort = "low"\n[mcp_servers.mail]\nmodel = "no"\n')
        (home / "own/.codex/config.toml").write_text("")
        (home / ".gemini/antigravity-cli/settings.json").write_text(json.dumps({"trustedWorkspaces": [str(home / "Trusted")]}))
        for name in ("codex", "agy", "claude"):
            install(name, home / "bin")
        env = {k: v for k, v in os.environ.items() if k not in ("CODEX_HOME", "AGENTSTRIP_GUEST")}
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
                assert 'sandbox_mode="read-only"' in told["args"] and {"--ignore-user-config", "--ignore-rules"} <= set(told["args"])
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
                assert 'sandbox_mode="workspace-write"' in told["args"] and "sandbox_workspace_write.network_access=false" in told["args"]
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
        check(0, "| files: ", "codex", "--write", home / "other", "--network")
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
                    assert {'shell_environment_policy.inherit="none"', 'web_search="live"', 'sandbox_mode="read-only"'} <= set(told["args"])
                    assert 'shell_environment_policy.inherit="core"' not in told["args"]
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
