<div align="center">

# agentstrip

**Claude, Codex and Antigravity subagents. One strip.**

Watch, stop and check your agents from all three in one place, without leaving Claude Code.<br>
A built-in skill teaches your main agent when to ask another one, and how to get a good answer.<br>
For the Claude desktop app and the terminal, on macOS and Windows.

[Install](#install) · [What you get](#what-you-get) · [Providers](#providers) · [Working with other agents](#working-with-other-agents) · [Local models](#local-models) · [OpenRouter](#openrouter) · [Use](#use) · [What it touches](#what-it-touches) · [Limits](#limits)

<img src="docs/hero.png" width="100%" alt="A chat with agent rows on the left and agentstrip on the right, listing four running agents and the finished ones">

<sub>All pictures show sample data.</sub>

</div>

## Install

```
/plugin install agentstrip --marketplace chrisj1259/agentstrip
```

Then start a new session. This needs Claude Code 2.1.275 or later. It was tested on 2.1.355 and 2.1.357.

This project was called Agent Deck before 0.11.0. If you used it then, install it again under the new name and move your settings: `mv ~/.agent-deck ~/.agentstrip`. The `/deck` commands are now `/strip`.

## What you get

- **Live rows.** Each agent's real model, current step and time. An agent's own helpers sit under it.
- **Stop** on every agent that runs in the background.
- **Results.** Open a finished agent for its answer and tokens, a Claude agent also for its cost and transcript, and an OpenRouter run for its cost. For the others the strip shows how the answer begins; the whole of it is in the chat and in the run's folder.
- **Usage** for this session's agents, added up per provider.
- **Three skills.** `delegate` helps your main agent use Codex, Gemini and Claude well. `local` hands small jobs to a model on your Mac. `openrouter` hands them to any model on OpenRouter.
- **The right logo.** A run through OpenRouter shows the logo of the company that made the model, such as DeepSeek, Grok or Mistral.
- **Your memory back.** Unload the local model with one press when you are done with it.

<table>
<tr>
<th align="center">Desktop app</th>
<th align="center">Terminal</th>
</tr>
<tr>
<td align="center" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/strip-dark.png">
  <img src="docs/strip-light.png" width="360" alt="The strip in the desktop app: running agents, finished agents, and usage for Claude, Codex and Gemini">
</picture>
</td>
<td align="center" valign="top">
<img src="docs/terminal.png" width="400" alt="The same strip drawn as text in the terminal">
</td>
</tr>
</table>

## Providers

Claude can hand work to other companies' agents. agentstrip puts them all in the same list, with the same controls.

| Provider | Live step and time | Stop | Result | Usage | Needs |
| --- | :-: | :-: | :-: | --- | --- |
| **Claude Code** | ✓ | ✓ | ✓ | Tokens and cost | Nothing extra |
| **Codex** (OpenAI) | ✓ | ✓ | ✓ | Tokens, 5-hour and weekly limits | [Codex](https://developers.openai.com/codex/cli/) signed in, Python 3.8 or later |
| **Antigravity** (Gemini) | ✓ | ✓ | ✓ | Tokens, once finished | Antigravity's `agy` signed in, Python 3.8 or later |
| **Local model** (LM Studio, Ollama, llama.cpp) | ✓ | ✓ | ✓ | Tokens, once finished | macOS, one of those programs, Codex, Python 3.8 or later. [Setup](#local-models) |
| **OpenRouter** (Grok, DeepSeek, Qwen, Kimi and more) | ✓ | ✓ | ✓ | Tokens and cost, once finished | macOS, an OpenRouter key, Codex, Python 3.8 or later. [Setup](#openrouter) |

For Codex and Gemini, with the provider's own tool signed in, just ask Claude:

```
Have Codex review the API, and ask Gemini for a second opinion on the plan.
```

Each run gets its own row. An agent that Claude starts some other way, such as a plain `codex exec`, `agy -p`, `gemini -p` or `claude -p`, also inside a script or in the background, still gets a row with its time and Stop. Its steps, answer and tokens are not known then. Agents you start yourself in another window are not shown. Other providers are not supported yet.

## Working with other agents

A second model is only useful if it gets the right job, a clear brief and a critical reader. The `delegate` skill teaches your main agent all three. It loads by itself when Claude is about to ask another agent, or when you say things like:

```
Get a second opinion from Codex on this plan.
Have Codex build the export in its own folder, then check it.
Push back on its second point.
```

**What the skill covers**

| Step | In short |
| --- | --- |
| Is it worth it? | For big plans, hard bugs, risky changes and parallel parts. Not for small edits, or work where each step needs the one before |
| Who | Codex reads the project, runs commands and tests. Gemini gives second opinions and searches the web, but only opens files it is pointed to. Claude does wide searches. A local model does small reading jobs |
| The brief | The outcome and why, the files, what is out of scope, and what a good answer holds. It leaves out the main agent's own opinion, so the helper is not steered |
| The check | An answer is a claim. The main agent opens the file or runs the test before it repeats it |
| Follow-ups | To test a finding or a fix, never to ask for more: extra review rounds mostly add false alarms |
| When it fails | It says so. It never moves the work to another company's model without asking you |

The advice comes from the makers' own prompting guides and from studies on [review rounds](https://arxiv.org/abs/2603.16244), [reviews by a second model](https://arxiv.org/abs/2610.01471), [errors that models share](https://arxiv.org/abs/2506.07962) and [when several agents help](https://research.google/blog/towards-a-science-of-scaling-agent-systems-when-and-why-agent-systems-work/).

**What a helper may do.** Agents that Claude Code starts itself keep the tools and permissions of your session. For all others the skill uses `scripts/ask.py`, and then a helper is held back:

- **It reads, and cannot change files**, unless it is asked to build.
- **It builds in a folder of its own**, outside the project. Codex can also write to the system's temporary folders. The main agent checks the result before anything goes in.
- **It has none of your connectors**, MCP servers, hooks or saved command rules. Antigravity has no switch for the hooks of its plugins.
- **It cannot start helpers of its own.**

**Your rules.** Write them in `~/.agentstrip/rules.md`, and the skills tell every main agent to read them before it asks anyone. They are instructions, not a lock. For example:

```markdown
- Ask Codex first. Ask two models only when I say so.
- Codex is my work account: never send it personal files.
```

**From another main agent.** Codex, Antigravity, or a local model that runs in one of them can use the same skills, though the strip itself only shows in Claude Code. Both programs look in `~/.agents/skills`, so link the skills there once, from a copy of this repo:

```bash
mkdir -p ~/.agents/skills && ln -s "$PWD/skills/delegate" "$PWD/skills/local" "$PWD/skills/openrouter" ~/.agents/skills/
```

On Windows, in PowerShell:

```powershell
New-Item -ItemType Directory -Force "$HOME\.agents\skills"
New-Item -ItemType Junction -Path "$HOME\.agents\skills\delegate" -Target "$PWD\skills\delegate"
```

A main agent that works in a sandbox has to ask you to run the launcher outside it.

## Local models

Claude can hand small read-only tasks to a model on your own computer. It decides by itself when that fits, or you can ask: "have the local model summarize the docs folder". If the server or the model is off, Claude asks before it starts anything. Nothing is ever downloaded, and a failed run is not repeated on a cloud model unless you agree.

**Setup:** none, if you have a current [Codex](https://developers.openai.com/codex/cli/) (no sign-in needed) and one of these running with a model loaded:

| Server | Found at |
| --- | --- |
| [LM Studio](https://lmstudio.ai) | The port and address set in LM Studio |
| [Ollama](https://ollama.com) | `OLLAMA_HOST`, or port 11434 |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) | Port 8080 |

The model must be able to use tools and be loaded with at least 16k of context; 32k or more is better. Ollama gives Macs with little memory only 4k, so raise it in Ollama's settings. Models that Ollama runs in its cloud are never used.

With LM Link set up in LM Studio, another computer may run the model, so the launcher refuses until you set `allow_remote` below. It asks LM Studio's `lms` tool about that, and cannot tell without it. A server may load a model again if it dropped it while idle.

If LM Studio asks for an API key, save the key in `~/.agentstrip/local.key`. It is sent only to a server on this computer; for another computer, name the file as `key_file` below. For another server or another computer, write `~/.agentstrip/local.json`; every line is optional:

```json
{
  "url": "http://127.0.0.1:1234/v1",
  "key_file": "~/path/to/a/file/with/the/key",
  "model": "the id the server lists",
  "allow_remote": false
}
```

Another server must offer the OpenAI Responses API and list its models at `/v1/models`. If it is of another kind than the three above, the launcher cannot check whether a model is loaded or runs in a cloud, so name only a server you trust. The launcher never searches your network: another computer is used only if you name it here, or link it in LM Studio, and set `allow_remote` to `true`. The task and every file the model reads then go there.

**Free the memory.** A loaded model keeps its memory while idle. Type `/strip free`, or press **Unload model** under Usage after a local run. That unloads the model the next run would use. In LM Studio it refuses while the model is at work, also for another program; Ollama finishes the current answer first; llama.cpp has to be closed by hand. The server stays on, and other programs that use the model lose it until you load it again.

**This is not a privacy wall.** Claude writes the task and reads the answer, so both reach Anthropic, along with anything the answer quotes.

## OpenRouter

Claude can hand small read-only tasks to any model on [OpenRouter](https://openrouter.ai) that can use tools. Name the model: "ask DeepSeek on OpenRouter to review scan.ts". Each run costs credits.

**Setup:** a current [Codex](https://developers.openai.com/codex/cli/) (no sign-in needed) and an [OpenRouter key](https://openrouter.ai/settings/keys). Save the key in `~/.agentstrip/openrouter.key`, or set `OPENROUTER_API_KEY`. Never paste it in a chat. A spending limit on the key is a good idea.

**The logo** is that of the model's maker. With `openrouter/auto`, which picks a model by itself, the row shows OpenRouter's mark until the first reply tells which model it was. A maker we have no logo for also shows OpenRouter's mark.

**What leaves your computer:** the task and every file the model reads go to OpenRouter and to the company that runs the model. The model can read only the folder it is given, but everything in there except `.env` files. What those companies may keep is set in [OpenRouter's privacy settings](https://openrouter.ai/settings/privacy).

## Use

The strip opens by itself when the first agent starts. In the terminal it does so only in a wide window (about 144 columns).

- `/strip` shows or hides it.
- `/strip free` [takes the local model out of memory](#local-models).
- `/strip mute` turns its alerts off or on, and is remembered.
- `/strip-check` prints what it recorded, for testing.

In the terminal, Ctrl+X then Tab enters the strip, Tab moves, Enter presses and Esc leaves. Do not press Esc inside a running agent's transcript: that can stop the agent. Use "← Main chat".

**Tokens** read like "62k in · 251 out". "In" leaves out text reused from the cache, so the sum can be lower than the one the app shows.

## Optional extras

- **input-router** adds a Hand-offs tab with the files Haiku read for Claude. **model-router** adds a line to an agent it moved to another model. These mods are not part of this repo.

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/handoffs-dark.png">
  <img src="docs/handoffs-light.png" width="360" alt="The Hand-offs tab: files Haiku read for Claude, with their size before and after">
</picture>

<sub>The Hand-offs tab, only with input-router.</sub>

</div>

## What it touches

The strip makes no network calls of its own and sends nothing anywhere. On your computer it:

- reads the run folders of its launchers, for those runs only;
- reads the end of the newest logs in `~/.codex/sessions`, only when a Codex agent ran, and keeps only the limit numbers;
- lists the running processes every 2 seconds (5 on Windows) once Claude has run a command, to find agents that a plain command started and to see whether a run is alive. It keeps an agent's process number, start time and model, never its command line. It ends one only when you press Stop on it;
- remembers the last 200 commands Claude ran, in memory and for this session only, to tell which one started an agent;
- opens a hand-off's notes, or shows its file in Finder, when you click (macOS only).

The launcher for Codex, Gemini and Claude, `scripts/ask.py`, runs only when an agent asks another one. It:

- starts that provider's own tool under your sign-in, so the task and what the helper reads go to that provider;
- limits it with that tool's own switches. Codex can read any file you can, also outside the project; Gemini and Claude only the folders they are given;
- keeps each conversation in `~/.agentstrip/runs`, and what helpers build in `~/.agentstrip/out`, until you delete them.

The local launcher, `scripts/local.py`, runs only when Claude hands a task to a local model. It:

- looks for a model server on this computer, or calls the one in your settings, and starts Codex with that server as its only model;
- lets the model run commands without writing files or using the network. It can read any file you can, also outside the project;
- keeps each run's task, steps and answer in `~/.agentstrip/runs` until you delete them;
- unloads the model only when you press Unload model, type `/strip free` or ask for it. Nothing loads it again by itself unless the server is set to;
- gives Codex an empty temporary home and turns its analytics off. In our tests Codex then contacted only the model server, but we cannot promise that for every version.

The OpenRouter launcher, `scripts/openrouter.py`, runs only when Claude hands a task to a model there. It:

- fetches OpenRouter's public model list, then starts Codex with OpenRouter as its only model provider and your key;
- lets the model run commands that read the folder it was given, without writing files or using the network;
- keeps each run's task, steps and answer in `~/.agentstrip/runs` until you delete them, never the key;
- gives Codex an empty temporary home and turns its analytics off. Codex still sends OpenRouter its own name and version, a random id for that run, the folder's full path, the date and your time zone.

## Limits

- Linux is not supported.
- An agent that a plain command starts can be missed if it lasts only a few seconds. One reached over SSH, over a web API or through another app's terminal is not seen. On Windows the search rests after an hour without a command. An agent of another session that was cut loose in the same second as a command here can show here too.
- `scripts/ask.py` was tested live on macOS with Codex 0.180.0 and Claude. With Gemini only a refused run was tested live, because the quota was used up. As main agents, Antigravity and local models are untested.
- On Windows, Codex reads and builds through `scripts/ask.py` from a normal desktop session. Over SSH it answers but could not run any command, with or without this launcher.
- Local models: macOS only, one run at a time, no editing. Tested live only with LM Studio and Qwen4 35B, on Codex 0.180.0. Ollama and llama.cpp were built from their documentation and tested with stand-ins.
- OpenRouter: macOS only, one round per run, no editing. Tested on Codex 0.180.0 with a stand-in server, not yet with a real key. Which model answered and what it cost are read from Codex's own log, so a Codex update can break those two; the row then shows the model you asked for.
- The mod API is young. A Claude Code update can break this.

## Develop

`claude plugin validate .`, `claude plugin test .`, `python3 scripts/ask_test.py`, `python3 scripts/local_test.py` and `python3 scripts/openrouter_test.py`. The Python checks need macOS.

## License

MIT, see [LICENSE](LICENSE). The logo files come from [T3 Code](https://github.com/pingdotgg/t3code), see [LICENSE-T3-CODE](LICENSE-T3-CODE), and for OpenRouter's models from [Lobe Icons](https://github.com/lobehub/lobe-icons), see [LICENSE-LOBE-ICONS](LICENSE-LOBE-ICONS), and [Simple Icons](https://github.com/simple-icons/simple-icons) (Xiaomi, CC0). How `scripts/ask.py` holds each tool back is adapted from [Council](https://github.com/chaseai-yt/council), see [LICENSE-COUNCIL](LICENSE-COUNCIL). All marks belong to their owners and only label which model ran. This project is not affiliated with any of these companies.
