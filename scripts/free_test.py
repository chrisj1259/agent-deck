#!/usr/bin/env python3
"""Self-check for free.py, with a fake LM Studio command. Run: python3 scripts/free_test.py"""
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

FREE = Path(__file__).with_name("free.py")


def main():
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp).resolve()
        (home / "bin").mkdir()
        (home / "pi").mkdir()
        (home / "pi/models.json").write_text(json.dumps({"providers": {"local": {
            "baseUrl": "http://127.0.0.1:1234/v1", "api": "openai-completions",
            "models": [{"id": "ready"}]}}}))
        (home / "pi/settings.json").write_text(json.dumps({"defaultProvider": "local", "defaultModel": "ready"}))
        lms = home / "bin/lms"
        lms.write_text(f"""#!/bin/sh
case "$1" in
  ps) if [ -f "{home}/gone" ]; then echo '[]'; else cat "{home}/state"; fi;;
  unload) [ "$2" = ready ] && touch "{home}/gone"; echo "$2" > "{home}/unloaded";;
esac
""")
        lms.chmod(0o755)
        env = {k: v for k, v in os.environ.items() if k not in ("AGENTSTRIP_GUEST", "PI_CODING_AGENT_DIR")}
        env.update(HOME=str(home), PI_CODING_AGENT_DIR=str(home / "pi"), PATH=os.pathsep.join([str(home / "bin"), "/usr/bin", "/bin"]))

        def run(row, code, says):
            (home / "gone").unlink(missing_ok=True)
            (home / "unloaded").unlink(missing_ok=True)
            (home / "state").write_text(json.dumps(row))
            proc = subprocess.run([sys.executable, str(FREE)], env=env, capture_output=True, text=True, timeout=30)
            assert proc.returncode == code and says in proc.stdout + proc.stderr, (proc.returncode, proc.stdout, proc.stderr)
            assert (home / "unloaded").exists() == (code == 0)
            if code:
                assert proc.stderr.startswith("free.py: "), proc.stderr
            return proc

        idle = [{"identifier": "ready", "status": "idle", "queued": 0, "deviceIdentifier": None}]
        busy = [{**idle[0], "status": "generating"}]
        out = run(idle, 0, "ready is out of memory")
        assert out.stdout.strip() == "ready is out of memory"
        run(busy, 5, "at work")
        run([], 4, "not loaded on this computer")
        lms.unlink()
        run(idle, 6, "lms is missing")
    print("free.py: all checks passed")


if __name__ == "__main__":
    main()
