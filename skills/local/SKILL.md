---
name: local
description: Hand a small, self-contained, read-only task to a model running on the user's own computer (LM Studio, Ollama or llama.cpp), such as summarizing files, searching a folder, explaining code or a second look. Use it by your own choice when a task fits, or when the user says "local model", "LM Studio", "Ollama", "ask Qwen" or "run it on my Mac". It can read files and run read-only commands; it cannot edit. It needs macOS, so do not use it on Windows.
---

# Local model

A local model is slower and weaker than you. Give it one clear task with a short answer, and check what it says before you rely on it. Do not use it for edits, for work that needs the web, or for anything urgent. **First read `~/.agentstrip/rules.md` if it exists**: the user's own rules beat this page.

1. Write the task to a file with a short, telling name, such as `find-dead-code.md`, in a temporary folder. The model sees nothing of this chat, so name the files and say what the answer should hold. Ask one question, with few instructions, and have it quote the line it relies on.
2. Run this in the background. In Claude Code, use Bash with `run_in_background: true` and a short `description` of the task, which the strip shows as the run's name. If you work in a sandbox yourself, as in Codex, ask for approval to run this one command outside it: it needs the model server and `~/.agentstrip`.

```
python3 "${CLAUDE_PLUGIN_ROOT}/scripts/local.py" --brief "<file>" --cwd "<project folder>"
```

It finds the server and a loaded model by itself. If the path above still starts with a `$`, use `<the folder of this SKILL.md>/../../scripts/local.py`. Write both paths out in full. Add `--model <id>` only when the user names a model. Start one run at a time and carry on with other work; the answer is the command's output.

## Free the memory

A loaded model keeps its memory while idle. When the user wants it back, run `local.py --free` in place of `--brief` and `--cwd`, or in Claude Code tell them about `/strip free`. It unloads the model that the next run would use; add `--model <id>` for another. Do not do it unasked: other programs may use the same model.

## When it does not run

- **Exit 6, a program is missing:** if the user asked for a local model, say which one, and offer to install it. If it was your own idea, do the task yourself and do not mention it, nor try a local model again this session.
- **Exit 3, the server is off, or exit 4, no model is ready:** ask the user whether to start it. Say which model, and that it can take a lot of memory. Ask at most once per session; after a no, do not bring it up again. Then do the task yourself if using a local model was your own idea; if the user asked for one, ask before you do it yourself. After a yes, start it the way the user's own notes say, or as below. Prefer a model that can use tools. Never download one.
  - LM Studio: `lms server start`, then `lms load <model> -c 32768`; `lms ls` lists what is there. `lms` may only be in `~/.lmstudio/bin`.
  - Ollama: open its app or run `ollama serve` in the background, then load a model that `ollama list` shows with `curl http://127.0.0.1:11434/api/generate -d '{"model": "<model>"}'`. Do not use `ollama run`, which downloads a missing model. If the context is too small, the user can raise it in the app's settings, or start the server with `OLLAMA_CONTEXT_LENGTH=32768`.
  - llama.cpp: only the user knows how they start it, so ask.
- **Exit 5, another run is going:** wait for it to end.
- **Exit 2, settings or API key:** tell the user what the message says. For a key, they save it in that file themselves; never ask for it in the chat or read the file. Do not change the settings, above all `allow_remote`, unless they ask.
- **Any other failure, or the user pressed Stop:** say so. Do not run the task again on a cloud model, such as a subagent or Codex, unless the user agrees.

Not for keeping something from the company that runs you: you write the task and read the answer, so both pass through you. If the user wants that, tell them.
