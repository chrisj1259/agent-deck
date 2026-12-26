---
name: openrouter
description: Hand a small, self-contained, read-only task to any model on OpenRouter. Use when the user says "OpenRouter" or names a model that only it has, such as Grok, DeepSeek, Qwen in the cloud, Kimi, GLM, Llama or Mistral. It costs the user money. It needs macOS, so do not use it on Windows.
---

# OpenRouter model

**First read `~/.agentstrip/rules.md` if it exists**: the user's own rules beat this page. The brief, and the files the model opens, go to OpenRouter and to the model's maker. If the rules say nothing about OpenRouter, send only public or non-private work, and ask the user before anything else. Never send keys or personal files.

Use the model the user named; if they named none, ask. Do not use it for edits or for work that needs the web, and check what it says before you rely on it.

1. Write the task to a file with a short, telling name, such as `review-parser.md`, in a temporary folder. The model sees nothing of this chat, so name the files and say what the answer should hold.
2. Run this in the background. In Claude Code, use Bash with `run_in_background: true` and a short `description` of the task, which the strip shows as the run's name. If you work in a sandbox yourself, as in Codex, ask for approval to run this one command outside it: it needs the network and `~/.agentstrip`.

```
python3 "${CLAUDE_PLUGIN_ROOT}/scripts/openrouter.py" --brief "<file>" --cwd "<project folder>" --model <author/model>
```

If the path above still starts with a `$`, use `<the folder of this SKILL.md>/../../scripts/openrouter.py`. Write both paths out in full. The model can read only the `--cwd` folder, not its `.env` files, so give it the smallest folder that holds the work. It does not get `AGENTS.md` by itself: name it in the brief if it matters. For an id you do not know, pass a short name such as `grok`: the message lists the real ones.

When it answers, tell the user which model answered and what it cost; both are on the last line.

The user can turn off training use of what is sent at openrouter.ai/settings/privacy.

## When it does not run

- **Exit 2, wrong use or settings:** say what the message says. For an unknown id, pick from the listed ones only if it is clearly the model the user meant, else ask. For a key, the user saves it in `~/.agentstrip/openrouter.key` or sets `OPENROUTER_API_KEY`; never ask for it in the chat or read it. For a refused folder, give a project folder.
- **Exit 3, OpenRouter cannot be reached:** say so and do not retry in a loop.
- **Exit 4, the model cannot do this** (no tools, or too little context): tell the user and let them choose another.
- **Exit 6, a program is missing or too old:** say which, and offer to install or update it.
- **Exit 1, any other failure, or the user pressed Stop:** say what the message says, such as no credits or a rate limit. Do not run the task again on another model unless the user agrees.
