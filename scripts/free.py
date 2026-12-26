#!/usr/bin/env python3
"""Takes a local model out of memory in LM Studio, if nothing is using it.

  python3 free.py [--model PROVIDER/ID|ID]
"""
import argparse
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

from ask import Failed, pi_model, refuse_guest


def lms_path():
    return shutil.which("lms") or shutil.which("lms", path=str(Path.home() / ".lmstudio/bin"))


def rows(lms):
    try:
        listed = subprocess.run([lms, "ps", "--json"], capture_output=True, text=True, timeout=15, check=True).stdout
        return json.loads(listed)
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        raise Failed("LM Studio did not say what is loaded, or did not answer") from None


def main():
    ap = argparse.ArgumentParser(description="Take a local model out of memory.")
    ap.add_argument("--model", help="a model id as Pi's models.json lists it")
    a = ap.parse_args()
    refuse_guest()
    try:
        _, _, model, _ = pi_model(a.model)
        lms = lms_path()
        if not lms:
            raise Failed("LM Studio's command lms is missing. Unload the model in LM Studio itself", 6)
        found = [m for m in rows(lms) if isinstance(m, dict) and m.get("identifier") == model]
        # A name that two computers share, or that reads as an option, could unload something else.
        if len(found) != 1 or found[0].get("deviceIdentifier") or model.startswith("-"):
            raise Failed(f"{model} cannot be told apart, or is not loaded on this computer", 4)
        if found[0].get("status") != "idle" or found[0].get("queued"):
            raise Failed(f"{model} is at work for something else. Try again when it is done", 5)
        try:
            subprocess.run([lms, "unload", model], capture_output=True, stdin=subprocess.DEVNULL, timeout=60)
        except (OSError, subprocess.SubprocessError):
            raise Failed("LM Studio did not say what is loaded, or did not answer") from None
        for _ in range(20):
            if model not in [m.get("identifier") for m in rows(lms) if isinstance(m, dict)]:
                print(f"{model} is out of memory")
                return 0
            time.sleep(0.5)
        raise Failed(f"{model} is still in memory. It may be finishing an answer")
    except Failed as err:
        print(f"free.py: {err}", file=sys.stderr)
        return err.code


if __name__ == "__main__":
    sys.exit(main())
