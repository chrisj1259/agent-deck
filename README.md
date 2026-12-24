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
| **Codex** (OpenAI) | ✓ | ✓ | ✓ | Tokens, 5-hour and weekly limits | [Council plugin](https://github.com/chaseai-yt/council) |
| **Antigravity** (Gemini) | ✓ | ✓ | ✓ | Tokens, once finished | [Council plugin](https://github.com/chaseai-yt/council) |
| **Local model** (LM Studio) | ✓ | ✓ | ✓ | Tokens, once finished | macOS, [LM Studio](https://lmstudio.ai), the Codex program, Python 3 |

For Codex and Gemini, with that plugin and the provider's own tool signed in, just ask Claude:

```
Have Codex review the API, and ask Gemini for a second opinion on the plan.
```

Each run gets its own row. The deck shows only runs Claude starts through that plugin or the local launcher below, not ones you start yourself in another window. Other providers are not supported yet.

### Local models

Claude can hand small read-only tasks to a model on your own computer. It decides by itself when that fits, or you can ask: "have the local model summarize the docs folder". If LM Studio's server or the model is off, Claude asks before it starts anything. Nothing is ever downloaded, and a failed run is not repeated on a cloud model unless you agree.

Load a model that can use tools in LM Studio, with at least 32k context (we tested 128k only), and start its server. That is all for a server on `127.0.0.1:1234` without a key. Codex needs no sign-in for this. For anything else, write `~/.agent-deck/local.json`; every line is optional:

```json
{
  "url": "http://127.0.0.1:1234/v1",
  "key_file": "~/path/to/a/file/with/the/key",
  "model": "the id the server lists",
  "allow_remote": false
}
```

An address that is not this computer's own loopback is refused until `allow_remote` is `true`. The task and every file the model reads then go to that address.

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

- reads the run folders of the council skill and of the local launcher, for those runs only;
- reads the end of the newest logs in `~/.codex/sessions`, only when a Codex agent ran, and keeps only the limit numbers;
- lists processes to see whether a Codex, Gemini or local run is alive, and ends one only when you press Stop on it;
- opens a hand-off's notes, or shows its file in Finder, when you click (macOS only).

The local launcher, `scripts/local.py`, runs only when Claude hands a task to a local model. It:

- calls the model server in your settings, and starts Codex with that server as its only model;
- lets the model run commands without writing files or using the network. It can read any file you can, also outside the project;
- keeps each run's task, steps and answer in `~/.agent-deck/runs` until you delete them;
- gives Codex an empty temporary home and turns its analytics off. In our tests Codex then contacted only the model server, but we cannot promise that for every version.

## Limits

- Linux is not supported.
- A finished Gemini run has not been tested live.
- Local models: LM Studio on macOS only, one run at a time, no editing. Tested live with one model, Qwen4 35B, on Codex 0.180.0.
- The mod API is young. A Claude Code update can break this.

## Develop

`claude plugin validate .`, `claude plugin test .` and `python3 scripts/local_test.py`

## License

MIT, see [LICENSE](LICENSE). The logo files come from [T3 Code](https://github.com/pingdotgg/t3code), see [LICENSE-T3-CODE](LICENSE-T3-CODE). The Claude, OpenAI and Antigravity marks belong to their owners and only label which model ran. This project is not affiliated with Anthropic, OpenAI or Google.
