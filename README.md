<div align="center">

# Agent Deck

**Claude, Codex and Antigravity subagents. One deck.**

Watch, stop and check your agents from every provider in one place, without leaving Claude Code.<br>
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

With that plugin and the provider's own tool signed in, just ask Claude:

```
Have Codex review the API, and ask Gemini for a second opinion on the plan.
```

Each run gets its own row. The deck shows only runs Claude starts through that plugin, not ones you start yourself in another window. Other providers are not supported yet.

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

The mod makes no network calls of its own and sends nothing anywhere. On your computer it:

- reads the run folders of the council skill, for those runs only;
- reads the end of the newest logs in `~/.codex/sessions`, only when a Codex agent ran, and keeps only the limit numbers;
- lists processes to see whether a Codex or Gemini run is alive, and ends one only when you press Stop on it;
- opens a hand-off's notes, or shows its file in Finder, when you click (macOS only).

## Limits

- Linux is not supported.
- A finished Gemini run has not been tested live.
- The mod API is young. A Claude Code update can break this.

## Develop

`claude plugin validate .` and `claude plugin test .`

## License

MIT, see [LICENSE](LICENSE). The logo files come from [T3 Code](https://github.com/pingdotgg/t3code), see [LICENSE-T3-CODE](LICENSE-T3-CODE). The Claude, OpenAI and Antigravity marks belong to their owners and only label which model ran. This project is not affiliated with Anthropic, OpenAI or Google.
