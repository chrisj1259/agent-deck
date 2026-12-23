# Agent Deck

A Claude Code mod that shows what every subagent of the current session is doing: its real model, current step, time, tokens and cost. It works in the Claude desktop app and in the terminal, on macOS and Windows.

## Install

```
/plugin install agent-deck --marketplace chrisj1259/agent-deck
```

Then start a new session. This needs Claude Code 2.1.275 or later. It was tested on 2.1.355 and 2.1.357.

## Use

The deck opens by itself when the first agent starts. In the terminal it does so only in a wide window (about 144 columns).

- `/deck` shows or hides it.
- `/deck mute` turns its alerts off or on, and is remembered.
- `/deck-check` prints what it recorded, for testing.

In the terminal, Ctrl+X then Tab enters the deck, Tab moves, Enter presses and Esc leaves. Do not press Esc inside a running agent's transcript: that can stop the agent. Use "← Main chat".

**Tokens** read like "62k in · 251 out". "In" leaves out text reused from the cache, so the sum can be lower than the one the app shows.

**Usage** adds up this session's agents per brand.

## Works with, all optional

- **Codex and Gemini runs** started with the council skill of the claudex-loop plugin get their own rows, with Stop.
- **Codex's 5-hour and weekly limits** show when a Codex agent ran.
- **input-router** adds a Hand-offs tab with the files Haiku read for Claude. **model-router** adds a line to an agent it moved to another model. These mods are not part of this repo.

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
