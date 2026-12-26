/** Codex, Gemini, Pi and OpenRouter as agents of Claude's own Agent tool, so the app counts and shows them as subagents. */
const BRANDS = { codex: 'codex', gemini: 'antigravity', pi: 'local', openrouter: 'openrouter' } as const
export type Seat = keyof typeof BRANDS

export const seatOf = (type = '') => /^agentstrip:(codex|gemini|pi|openrouter)$/.exec(type)?.[1] as Seat | undefined
export const brandOf = (seat: Seat) => BRANDS[seat]

/** What an agent was asked: the launcher's options, if the first line has any, and the task. */
export function taskOf(prompt: string) {
  const [, line = '', rest = prompt] = /^\s*(--[a-z][^\n]*)\n([\s\S]*)$/.exec(prompt) ?? []
  const options = (line.match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g) ?? []).map(w => w.replace(/"([^"]*)"|'([^']*)'/g, '$1$2'))
  const at = options.findIndex(o => /^--model(=|$)/.test(o))
  return { options, brief: rest.trim(), model: at < 0 ? '' : options[at]!.split('=')[1] ?? options[at + 1] ?? '' }
}

/** Whether a message is a helper's report: by its sender, or by the last line its launcher adds when Claude gave the agent a name. */
export const isReport = (from: string, text: string) =>
  Boolean(seatOf(from)) || /\[(?:(?:codex|gemini|pi) \| |OpenRouter model: )[^\n]*$/.test(text.trimEnd())

export const CUT = 'It was stopped.'
/** Why the launcher's command broke off. A stop from Claude Code's own list ends it under us, and Claude would read that as a start that failed. */
export const whyCut = (err: unknown) => (/ aborted\b/.test(String(err)) ? CUT : `It could not be started: ${err}`)
