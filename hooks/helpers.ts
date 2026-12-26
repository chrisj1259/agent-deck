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

/** Which helper wrote a report, from the last line its launcher adds: `[pi | model: x]` or `[OpenRouter model: x] cost $0.01`. */
export function signedBy(report: string) {
  const [, seat, model] = /\[(codex|gemini|pi) \| (?:model: ([^|\]\n]+?) ?[|\]])?[^\n]*$/.exec(report.trimEnd()) ?? []
  if (seat) return { brand: brandOf(seat as Seat), model: model ?? '' }
  const router = /\[OpenRouter model: ([^\]\n]+)\][^\n]*$/.exec(report.trimEnd())
  return router ? { brand: BRANDS.openrouter, model: router[1]! } : undefined
}
