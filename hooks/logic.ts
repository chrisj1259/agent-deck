import type { AgentInfo } from 'claude-code'

import type { Agent, HandOff, Limits, Move, Spent } from '../types'

export const QUIET_MS = 120_000

export const isLive = (a: Agent) => a.status === 'running' || a.status === 'waiting'

export const childOf = (list: readonly Agent[], a: Agent) =>
  list.find(c => c.parentId === a.id && isLive(c))

/** The child it is held on. A parent that works on beside a background child is not waiting. */
const heldOn = (list: readonly Agent[], a: Agent) =>
  a.status === 'waiting' || (a.status === 'running' && a.step === STEPS.Agent) ? childOf(list, a) : undefined

export const isQuiet = (list: readonly Agent[], a: Agent, now: number) =>
  a.status === 'running' && !a.pid && now - a.seen >= QUIET_MS && !heldOn(list, a)

const STATUS = {
  pending: 'waiting', running: 'running', waiting: 'waiting', idle: 'waiting',
  completed: 'done', failed: 'failed', killed: 'stopped',
} as const

/** Whether Claude Code itself runs it, so it has a transcript and the engine knows of it. */
export const isClaudes = (a: Spent) => a.rounds === undefined && !a.pid

/** What the engine says of an agent now, laid over its row. The same object when nothing changed. */
export function merge(a: Agent, info: AgentInfo | undefined, now: number): Agent {
  if (!isClaudes(a)) return a
  // The engine drops an ended agent; a new one may take a moment to be listed.
  if (!info) return isLive(a) && now - a.start > 5000 ? { ...a, status: 'done', end: now, isStopping: false } : a
  const status = STATUS[info.status]
  // What it read for the first time: text reused from the cache comes back on every step and would count again each time.
  const input = Math.max(a.input ?? 0, (info.usage ?? []).reduce((n, u) => n + (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0), 0))
  const next: Agent = {
    ...a,
    status,
    // Not from `usage`: that also lists the models of its advisor and other side requests.
    model: info.lastRequest?.model ?? info.model ?? a.model,
    tokens: Math.max(a.tokens, (info.usage ?? []).reduce((n, u) => n + u.output_tokens, 0)),
    ...(input ? { input } : {}),
    ...(info.cost ? { cost: info.cost.usd } : {}),
    ...(info.parentId ? { parentId: info.parentId } : {}),
  }
  if (isLive(a) && !isLive(next)) Object.assign(next, { end: now, isStopping: false })
  // It was given more work: time the new run.
  if (!isLive(a) && isLive(next)) Object.assign(next, { start: now, seen: now, end: undefined })
  return JSON.stringify(next) === JSON.stringify(a) ? a : next
}

/** Whether an agent went down with a parent that was stopped: the engine drops such a child without a word. */
export function isCutOff(list: readonly Agent[], a: Agent, now: number): boolean {
  const parent = list.find(p => p.id === a.parentId)
  if (!parent || parent === a) return false
  // Later than that, a background child ended by itself.
  return parent.isStopping || (parent.status === 'stopped' && now - (parent.end ?? 0) < 5000) || isCutOff(list, parent, now)
}

/** Every live row, and the newest ended ones. */
export function trim(list: Agent[]): Agent[] {
  const ended = list.filter(a => !isLive(a))
  const drop = new Set(ended.slice(0, Math.max(0, ended.length - 100)))
  return drop.size ? list.filter(a => !drop.has(a)) : list
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

export const tokens = (n: number) =>
  n < 1000 ? `${n}` : n < 9950 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`

/** Both ways where what it read is known, else what it wrote. */
export const flow = (out: number, input = 0) => (input ? `${tokens(input)} in · ${tokens(out)} out` : out ? `${tokens(out)} out` : '')

export const price = (usd: number) => (usd < 0.01 ? 'under $0.01' : `about $${usd.toFixed(2)}`)

/** A Claude agent that only passes a question on to Codex: its tokens are Claude's. */
export const isRelay = (a: Spent) => a.brand === 'codex' && isClaudes(a)

export const BRAND = { claude: 'Claude', codex: 'Codex', antigravity: 'Gemini', local: 'Local', openrouter: 'OpenRouter' } as const

/** Who ran it. Local models share one brand, as do OpenRouter's, so such a run goes by its model. A relay's model is Claude's, not Codex's. */
export const whoOf = (a: Agent) =>
  a.brand === 'claude' ? modelName(a.model) || BRAND.claude
  : a.brand === 'codex' && a.model && !isRelay(a) ? `${BRAND.codex} ${a.model}`
  : ((a.brand === 'local' || a.brand === 'openrouter') && a.model) || BRAND[a.brand]

/** How Claude reached a run outside Claude Code. */
export const askedLine = (a: Agent) =>
  a.pid ? `It was started by a plain command, so its steps, answer and tokens are not known here.${a.model ? ` Model: ${a.model}.` : ''}`
  : a.rounds === undefined ? '' : `Claude asked it${a.brand === 'local' ? ' on your local model server' : a.brand === 'openrouter' ? ' on OpenRouter' : ''}.${a.model ? ` Model: ${a.model}.` : ''}`

/** What the strip offers for the local model's memory: nothing while it works, and again a minute after it was freed, since anything may have loaded it since. */
export const memoryOf = (list: readonly Agent[], freed: number, now: number) => {
  if (list.some(a => a.brand === 'local' && isLive(a))) return ''
  return freed < 0 ? 'Unloading' : freed && now - freed < 60_000 ? 'Out of memory' : 'Unload model'
}

/** What the session's agents came to, for each brand that has one. */
export function usageOf(all: readonly Spent[]) {
  const spent = (rows: Spent[]) => {
    const sum = (pick: (a: Spent) => number) => rows.reduce((n, a) => n + pick(a), 0)
    const usd = sum(a => a.cost ?? 0)
    return [flow(sum(a => a.tokens), sum(a => a.input ?? 0)), usd ? price(usd) : ''].filter(Boolean).join(' · ')
  }
  return (['claude', 'codex', 'antigravity', 'local', 'openrouter'] as const).flatMap(brand => {
    const rows = all.filter(a => a.brand === brand)
    if (rows.length === 0) return []
    const known = spent(rows.filter(a => !isRelay(a)))
    // ask.py and openrouter.py record no tokens for a run that is still going or broke off, and a relay's Codex tokens are unknown.
    const isPartial = rows.some(a => a.pid || (brand !== 'claude' && (isRelay(a) || !a.tokens)))
    return [{
      brand,
      name: BRAND[brand],
      facts: [`${rows.length} ${rows.length === 1 ? 'agent' : 'agents'}`, known && `${isPartial ? 'at least ' : ''}${known}`].filter(Boolean).join(' · '),
      relay: spent(rows.filter(isRelay)),
    }]
  })
}

const WINDOWS: Record<number, string> = { 300: '5-hour limit', 10080: 'Weekly limit' }

/** The newest plan limits in the end of a Codex log. Other lines hold private prompts and are not even parsed. */
export function limitsOf(log: string): Limits | undefined {
  for (const line of log.split('\n').reverse()) {
    if (!line.includes('"token_count"')) continue
    try {
      const { type, timestamp, payload } = JSON.parse(line)
      const limits = payload.rate_limits
      if (type !== 'event_msg' || payload.type !== 'token_count' || !limits || (limits.limit_id ?? 'codex') !== 'codex') continue
      return {
        at: new Date(timestamp).toISOString(),
        meters: [limits.primary, limits.secondary].flatMap(w => {
          const name = WINDOWS[w?.window_minutes]
          return name && Number.isFinite(w.used_percent) && Number.isFinite(w.resets_at)
            ? [{ name, percent: Math.round(w.used_percent), resetsAt: new Date(w.resets_at * 1000).toISOString() }]
            : []
        }),
      }
    } catch {
      continue // A cut or odd line.
    }
  }
  return undefined
}

export function modelName(id: string): string {
  const family = /haiku|sonnet|opus|fable/i.exec(id)?.[0].toLowerCase()
  return family ? family[0]!.toUpperCase() + family.slice(1) : id
}

const STEPS: Record<string, string> = {
  Bash: 'Running a command',
  PowerShell: 'Running a command',
  Read: 'Reading a file',
  Grep: 'Searching files',
  Glob: 'Searching files',
  Edit: 'Editing a file',
  Write: 'Writing a file',
  WebSearch: 'Searching the web',
  WebFetch: 'Reading a web page',
  Agent: 'Starting a helper',
  SubagentHandback: 'Writing its report',
}
/** What a guest is doing, from the end of its event log (Gemini's or Codex's format). */
export function guestStep(log: string): string | undefined {
  for (const line of log.trimEnd().split('\n').reverse()) {
    let e
    try {
      e = JSON.parse(line) as { step_update?: { step_type?: string; state?: string; tool_name?: string }; item?: { type?: string }; type?: string; toolName?: string; assistantMessageEvent?: { type?: string } }
    } catch {
      continue // The first line of a tail is usually cut.
    }
    const turn = e.assistantMessageEvent?.type
    if (e.type === 'tool_execution_start' || e.type === 'tool_execution_update' || e.type === 'tool_execution_end') {
      const tool = e.toolName ?? ''
      return tool === 'bash' ? 'Running a command' : /^(read|grep|find|ls)$/.test(tool) ? 'Reading files' : 'Thinking'
    }
    if (e.type === 'message_update' && turn) {
      if (turn.startsWith('text_')) return 'Writing its answer'
      if (turn.startsWith('thinking_') || turn.startsWith('toolcall_')) return 'Thinking'
      continue
    }
    const kind = e.step_update?.step_type === 'tool' ? e.step_update.tool_name : (e.step_update?.step_type ?? e.item?.type)
    if (!kind) continue
    if (/web|browser|url/.test(kind)) return 'Searching the web'
    if (/command|shell|terminal/.test(kind)) return 'Running a command'
    if (/file|dir|grep|find|read|view/.test(kind)) return 'Reading files'
    if (/response|message/.test(kind)) return 'Writing its answer'
    return 'Thinking'
  }
  return undefined
}

export const stepOf = (tool: string) =>
  STEPS[tool] ?? `Using ${tool.startsWith('mcp__') ? tool.split('__')[1] : tool}`

/** Line 2 of a row, after the model. */
export function lineOf(list: readonly Agent[], a: Agent): string {
  const child = heldOn(list, a)
  // The engine tells a mod that an agent failed, not why.
  if (a.status === 'failed' && a.step === 'Finishing') return 'Ended with an error'
  return child ? `Waiting on ${child.name}` : a.step
}

export function timeOf(list: readonly Agent[], a: Agent, now: number): string {
  if (a.isStopping && isLive(a)) return 'Stopping'
  if (isQuiet(list, a, now)) return `Quiet ${Math.floor((now - a.seen) / 60_000)}m`
  const took = duration((a.end ?? now) - a.start)
  if (a.status === 'failed') return `Failed ${took}`
  if (a.status === 'stopped') return `Stopped ${took}`
  return took
}

/** Rows in order, a child right under its parent while that parent is in the same group. */
export function grouped(list: readonly Agent[]) {
  const byId = new Map(list.map(a => [a.id, a]))
  // A child follows its top parent's group, so an ended child stays under a running parent.
  const top = (a: Agent): Agent => {
    const parent = a.parentId ? byId.get(a.parentId) : undefined
    return parent && parent !== a ? top(parent) : a
  }
  const walk = (roots: Agent[]) => {
    const rows: { agent: Agent; depth: number }[] = []
    const add = (a: Agent, depth: number) => {
      rows.push({ agent: a, depth: Math.min(depth, 3) })
      order(list.filter(c => c.parentId === a.id)).forEach(c => add(c, depth + 1))
    }
    order(roots).forEach(a => add(a, 0))
    return rows
  }
  const roots = list.filter(a => top(a) === a)
  // A live child keeps its whole family under Running.
  const hasLive = (r: Agent) => list.some(a => top(a) === r && isLive(a))
  return { running: walk(roots.filter(hasLive)), finished: walk(roots.filter(r => !hasLive(r))) }
}
const order = (list: Agent[]) =>
  [...list].sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || b.start - a.start)

/** Git Bash on Windows writes D:\\x as /d/x; Claude Code's file calls need the drive. A Mac has no one-letter root folder. */
const plainPath = (path: string) => path.replace(/\\/g, '/').replace(/^\/([A-Za-z])\//, '$1:/')

/** The person's home folder, from where this mod is installed. */
export const homeOf = (root: string) => /^(?:\/Users\/[^/]+|[A-Za-z]:[\\/]Users[\\/][^\\/]+)/.exec(root)?.[0].replace(/\\/g, '/')

/**
 * Whether a command line is a guest's own: it names its run folder, or is the guest's program.
 * Windows has no process group to check and soon reuses a number, so there only the folder counts, in any letter case.
 */
export const isGuest = (command: string, runDir: string) => {
  const plain = command.replace(/\\/g, '/')
  // Both guests are started with a file inside it. The closing slash keeps out a folder whose name only begins the same.
  if (/^[A-Za-z]:/.test(runDir)) return plain.toLowerCase().includes(`${runDir.replace(/\/+$/, '').toLowerCase()}/`)
  return plain.includes(runDir) || /(^|[\\/"])(agy|codex)(\.exe)?["\s]/.test(command) || command.trim() === 'pi'
}

/** A run folder is named after the brief's file, cut the same way as in scripts/ask.py. */
export const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)

/** The names a run folder can hold for each brand. */
const SEAT = { codex: 'codex', antigravity: 'gemini', local: 'pi', openrouter: 'openrouter' } as const

/**
 * The guests a shell command starts through this repo's scripts/ask.py or scripts/openrouter.py.
 */
export function guestsOf(typed: string) {
  // A command split over lines with \ (or ` in PowerShell) is one command.
  const command = typed.replace(/[\\`]\r?\n/g, ' ')
  if (!/\bpython/.test(command)) return []
  const value = (args: string, flag: string) => {
    const m = new RegExp(`--${flag}[= ]+(?:"([^"]+)"|'([^']+)'|(\\S+))`).exec(args)
    return m?.[1] ?? m?.[2] ?? m?.[3]
  }
  const asked = command.includes('ask.py') ? [...command.matchAll(/(?<=\s["']?)(codex|gemini|pi)["']?\s+([^\n;&|]*--(?:brief|run-dir)[^\n;&|]*)/g)] : []
  const openrouter = [...command.matchAll(/\b(openrouter)\.py["']?\s+([^\n;&|]*--brief[^\n;&|]*)/g)]
  return [...asked, ...openrouter].map(([, seat, args]) => {
    const dir = value(args!, 'run-dir')
    const file = (value(args!, 'brief') ?? '').split(/[\\/]/).pop()!.replace(/\.[^.]*$/, '')
    // Only OpenRouter's is read: it draws the maker's logo before the run has written anything.
    const model = seat === 'openrouter' ? value(args!, 'model') : undefined
    return {
      brand: seat === 'gemini' ? 'antigravity' as const : seat === 'pi' ? 'local' as const : seat as 'codex' | 'openrouter',
      model: model && !model.includes('$') ? model : '',
      brief: slugOf(file),
      // A path with a shell variable in it cannot be read from here.
      runDir: dir && /^(\/|[A-Za-z]:)/.test(dir) && !dir.includes('$') ? plainPath(dir) : undefined,
    }
  })
}

/** The app's own wording: "Resets at 4:20 PM" today, else the day too. */
export function whenOf(verb: string, iso: string, now: number): string {
  const at = new Date(iso)
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return at.toDateString() === new Date(now).toDateString() ? `${verb} at ${time}` : `${verb} ${at.toLocaleDateString([], { weekday: 'short' })} ${time}`
}

export const sizeOf = (c: HandOff) =>
  c.after === null ? `${tokens(c.before)} tokens` : `${tokens(c.before)} to ${tokens(c.after)} tokens`

/** What the hand-offs of a chat came to: only finished ones have both sizes. */
export function handOffTotal(cards: HandOff[]): string {
  const read = cards.filter(c => c.after !== null)
  if (read.length === 0) return ''
  const sum = (pick: (c: HandOff) => number) => read.reduce((n, c) => n + pick(c), 0)
  // Haiku's price counts every hand-off, also those that gave nothing.
  const usd = cards.reduce((n, c) => n + (c.usd ?? 0), 0)
  return `${tokens(sum(c => c.before))} to ${tokens(sum(c => c.after ?? 0))} tokens${usd ? ` · ${price(usd)}` : ''}`
}

/** Why an agent runs on another model than its parent, when model-router chose it. */
export function movedLine(m: Move): string {
  const saved = m.saved === null ? '' : m.saved < 0 ? `, costing ${price(-m.saved)} more` : `, saving ${price(m.saved)}`
  return `Model Router moved it from ${modelName(m.from)} to ${modelName(m.to)}${saved}.`
}

/** A moment as the launchers name their folders: runs/YYYYMMDD/HHMMSS-seat-brief-xxxx, in local time. */
export function stamp(ms: number) {
  const d = new Date(ms)
  const join = (...parts: number[]) => parts.map(n => String(n).padStart(2, '0')).join('')
  return { day: join(d.getFullYear(), d.getMonth() + 1, d.getDate()), time: join(d.getHours(), d.getMinutes(), d.getSeconds()) }
}

/** Whether a run folder can be this guest's. The name holds the time, since $.fs.list gives folders no date. */
export const isRunOf = (folder: string, a: Agent) =>
  a.brand !== 'claude' && folder.slice(0, 6) >= stamp(a.start).time && folder.slice(6).startsWith(`-${SEAT[a.brand]}-${a.brief}-`)

/** The first sentence of a guest's error, without the tool's own prefix. */
export const runError = (error?: string | null) =>
  (error ?? '').replace(/^.*?status ERROR: /, '').split(/\. | \| |\n/)[0]?.trim().slice(0, 120) || 'Ended with an error'
