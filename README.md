<div align="center">

# Agent Deck

**Claude, Codex and Antigravity subagents. One deck.**

Watch, stop and check your agents from all three in one place, without leaving Claude Code.<br>
For the Claude desktop app and the terminal, on macOS and Windows.

[Install](#install) · [Providers](#providers) · [What you get](#what-you-get) · [Use](#use) · [What it touches](#what-it-touches) · [Limits](#limits)

<img src="docs/hero.png" width="100%" alt="A chat with agent rows on the left and Agent Deck on the right, listing four running agents and the finished ones">

<sub>All pictures show sample data.</sub>

</div>

## Install

```
/plugin install agent-deck --marketplace chrisj1259/agent-deck
```

Then start a new session. This needs Claude Code 2.1.275 or later. It was tested on 2.1.355 and 2.1.357.

## Providers

Claude can hand work to other companies' agents. Agent Deck puts them all in the same list, with the same controls.

| Provider | Live step and time | Stop | Result | Usage | Needs |
| --- | :-: | :-: | :-: | --- | --- |
| **Claude Code** | ✓ | ✓ | ✓ | Tokens and cost | Nothing extra |
| **Codex** (OpenAI) | ✓ | ✓ | ✓ | Tokens, 5-hour and weekly limits | [Codex](https://developers.openai.com/codex/cli/) signed in, Python 3 |
| **Antigravity** (Gemini) | ✓ | ✓ | ✓ | Tokens, once finished | Antigravity's `agy` signed in, Python 3 |
| **Local model** (LM Studio, Ollama, llama.cpp) | ✓ | ✓ | ✓ | Tokens, once finished | macOS, one of those programs, Codex, Python 3. [Setup](#local-models) |

For Codex and Gemini, with the provider's own tool signed in, just ask Claude:

```
Have Codex review the API, and ask Gemini for a second opinion on the plan.
```

Each run gets its own row. An agent that Claude starts some other way, such as a plain `codex exec`, `agy -p`, `gemini -p` or `claude -p`, also inside a script or in the background, still gets a row with its time and Stop. Its steps, answer and tokens are not known then. Agents you start yourself in another window are not shown. Other providers are not supported yet.

### How agents work together

The deck comes with a skill, `delegate`, that tells the main agent when another agent is worth it, which one fits, how to brief it, and to check the answer before relying on it. It starts them with `scripts/ask.py`:

- **By default a helper cannot change files.** It has none of your connectors, MCP servers, hooks or saved command rules. Antigravity has no switch for the hooks of its plugins.
- **It can build in a folder of its own**, outside the project. Codex can also write to the system's temporary folders. The main agent checks the result before anything goes in.
- **A follow-up** continues the same conversation.
- A helper cannot start helpers, and a failed run is never moved to another company's model unless you agree.

Write your own rules, such as whom to ask first or what a provider may never see, in `~/.agent-deck/rules.md`. Every main agent reads them before it asks anyone.

**From another main agent.** Codex, Antigravity, or a local model that runs in one of them can use the same skills, though the deck itself only shows in Claude Code. Both programs look in `~/.agents/skills`, so link them there once, from a copy of this repo:

```
ln -s "$PWD/skills/delegate" "$PWD/skills/local" ~/.agents/skills/
```

A main agent that works in a sandbox has to ask you to run the launcher outside it.

### Local models

Claude can hand small read-only tasks to a model on your own computer. It decides by itself when that fits, or you can ask: "have the local model summarize the docs folder". If the server or the model is off, Claude asks before it starts anything. Nothing is ever downloaded, and a failed run is not repeated on a cloud model unless you agree.

**Setup:** none, if you have a current [Codex](https://developers.openai.com/codex/cli/) (no sign-in needed) and one of these running with a model loaded:

| Server | Found at |
| --- | --- |
| [LM Studio](https://lmstudio.ai) | The port and address set in LM Studio |
| [Ollama](https://ollama.com) | `OLLAMA_HOST`, or port 11434 |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) | Port 8080 |

The model must be able to use tools and be loaded with at least 16k of context; 32k or more is better. Ollama gives Macs with little memory only 4k, so raise it in Ollama's settings. Models that Ollama runs in its cloud are never used.

With LM Link set up in LM Studio, another computer may run the model, so the launcher refuses until you set `allow_remote` below. A server may load a model again if it dropped it while idle.

If LM Studio asks for an API key, save the key in `~/.agent-deck/local.key`. For another server or another computer, write `~/.agent-deck/local.json`; every line is optional:

```json
{
  "url": "http://127.0.0.1:1234/v1",
  "key_file": "~/path/to/a/file/with/the/key",
  "model": "the id the server lists",
  "allow_remote": false
}
```

Another server must offer the OpenAI Responses API. The launcher never searches your network: another computer is used only if you name it here and set `allow_remote` to `true`. The task and every file the model reads then go there.

**This is not a privacy wall.** Claude writes the task and reads the answer, so both reach Anthropic, along with anything the answer quotes.

## What you get

- **Live rows.** Each agent's real model, current step and time. An agent's own helpers sit under it.
- **Stop** on every running agent.
- **Results.** Open a finished agent for its answer, tokens, cost and transcript.
- **Usage** for this session's agents, added up per provider.

<table>
<tr>
<th align="center">Desktop app</th>
<th align="center">Terminal</th>
</tr>
<tr>
<td align="center" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/deck-dark.png">
  <img src="docs/deck-light.png" width="360" alt="The deck in the desktop app: running agents, finished agents, and usage for Claude, Codex and Gemini">
</picture>
</td>
<td align="center" valign="top">
<img src="docs/terminal.png" width="400" alt="The same deck drawn as text in the terminal">
</td>
</tr>
</table>

## Use

The deck opens by itself when the first agent starts. In the terminal it does so only in a wide window (about 144 columns).

- `/deck` shows or hides it.
- `/deck free` takes the local model out of memory. After a local run, **Unload model** in the Usage list does the same. In LM Studio it refuses while the model is at work, also for another program; Ollama finishes the current answer first.
- `/deck mute` turns its alerts off or on, and is remembered.
- `/deck-check` prints what it recorded, for testing.

In the terminal, Ctrl+X then Tab enters the deck, Tab moves, Enter presses and Esc leaves. Do not press Esc inside a running agent's transcript: that can stop the agent. Use "← Main chat".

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

The deck makes no network calls of its own and sends nothing anywhere. On your computer it:

- reads the run folders of its two launchers, for those runs only;
- reads the end of the newest logs in `~/.codex/sessions`, only when a Codex agent ran, and keeps only the limit numbers;
- lists the running processes every 2 seconds (5 on Windows) once Claude has run a command, to find agents that a plain command started and to see whether a run is alive. It keeps an agent's process number, start time and model, never its command line. It ends one only when you press Stop on it;
- opens a hand-off's notes, or shows its file in Finder, when you click (macOS only).

The launcher for Codex, Gemini and Claude, `scripts/ask.py`, runs only when an agent asks another one. It:

- starts that provider's own tool under your sign-in, so the task and what the helper reads go to that provider;
- limits it with that tool's own switches. Codex can read any file you can, also outside the project; Gemini and Claude only the folders they are given;
- keeps each conversation in `~/.agent-deck/runs`, and what helpers build in `~/.agent-deck/out`, until you delete them.

The local launcher, `scripts/local.py`, runs only when Claude hands a task to a local model. It:

- looks for a model server on this computer, or calls the one in your settings, and starts Codex with that server as its only model;
- lets the model run commands without writing files or using the network. It can read any file you can, also outside the project;
- keeps each run's task, steps and answer in `~/.agent-deck/runs` until you delete them;
- unloads the model only when you press Unload model, type `/deck free` or ask for it. The server stays on, and nothing loads the model again by itself unless the server is set to. llama.cpp has to be closed by hand;
- gives Codex an empty temporary home and turns its analytics off. In our tests Codex then contacted only the model server, but we cannot promise that for every version.

## Limits

- Linux is not supported.
- An agent that a plain command starts can be missed if it lasts only a few seconds. One reached over SSH, over a web API or through another app's terminal is not seen. On Windows the search rests after an hour without a command.
- `scripts/ask.py` was tested live on macOS with Codex 0.180.0 and Claude. With Gemini only a refused run was tested live, because the quota was used up. On Windows it is untested. As main agents, Antigravity and local models are untested.
- Local models: macOS only, one run at a time, no editing. Tested live only with LM Studio and Qwen4 35B, on Codex 0.180.0. Ollama and llama.cpp were built from their documentation and tested with stand-ins.
- The mod API is young. A Claude Code update can break this.

## Develop

`claude plugin validate .`, `claude plugin test .`, `python3 scripts/ask_test.py` and `python3 scripts/local_test.py`

## License

MIT, see [LICENSE](LICENSE). The logo files come from [T3 Code](https://github.com/pingdotgg/t3code), see [LICENSE-T3-CODE](LICENSE-T3-CODE). How `scripts/ask.py` holds each tool back is adapted from [Council](https://github.com/chaseai-yt/council), see [LICENSE-COUNCIL](LICENSE-COUNCIL). The Claude, OpenAI and Antigravity marks belong to their owners and only label which model ran. This project is not affiliated with Anthropic, OpenAI or Google.
