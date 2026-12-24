---
name: local
description: Hand a small, self-contained, read-only task to a model running on the user's own computer (LM Studio), such as summarizing files, searching a folder, explaining code or a second look. Use it by your own choice when a task fits, or when the user says "local model", "LM Studio", "ask Qwen" or "run it on my Mac". It can read files and run read-only commands; it cannot edit.
---

# Local model

A local model is slower and weaker than you. Give it one clear task with a short answer, and check what it says before you rely on it. Do not use it for edits, for work that needs the web, or for anything urgent.

1. Write the task to a file with a short, telling name, such as `find-dead-code.md`, in a temporary folder. The model sees nothing of this chat, so name the files and say what the answer should hold.
2. Run this with Bash, in the background (`run_in_background: true`), with a short `description` of the task. The deck shows that text as the run's name.

```
python3 "${CLAUDE_PLUGIN_ROOT}/scripts/local.py" --brief "<file>" --cwd "<project folder>"
```

Write both paths out in full. Add `--model <id>` only when the user names a model. Start one run at a time and carry on with other work; the answer is the command's output.

## When it does not run

- **Exit 3, the server is off, or exit 4, the model is not loaded:** ask the user whether to start it. Say which model, and that it can take a lot of memory. Ask at most once per session; after a no, do the task yourself or leave it, and do not bring it up again. After a yes, start it the way the user's own notes say, or with `lms server start` and `lms load <model> -c 32768`. `lms ls` lists what is downloaded. Never download a model.
- **Exit 5, another run is going:** wait for it to end.
- **Exit 2, settings:** tell the user what the message says. Do not change the settings, above all `allow_remote`, unless they ask.
- **Any other failure, or the user pressed Stop:** say so. Do not run the task again on a cloud model, such as a subagent or Codex, unless the user agrees.

Not for keeping something from Anthropic: you write the task and read the answer, so both pass through you. If the user wants that, tell them.
