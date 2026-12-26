export type Status = 'running' | 'waiting' | 'done' | 'failed' | 'stopped'

export type Agent = {
  id: string
  /** The chat calls that started or resumed it. */
  toolUseIds: string[]
  parentId?: string
  brand: 'claude' | 'codex' | 'antigravity' | 'local' | 'openrouter'
  name: string
  model: string
  asked?: string
  isBackground: boolean
  status: Status
  step: string
  tokens: number
  /** Runs of ask.py and openrouter.py only: what it read, without reused text. */
  input?: number
  cost?: number
  isStopping?: boolean
  start: number
  seen: number
  end?: number
  /** Runs of ask.py and openrouter.py only: its folder once known, the brief's file name, and the rounds it held at the start. */
  runDir?: string
  brief?: string
  rounds?: number
  /** Found in the process list only: its process there. */
  pid?: string
}

/** One big file or result Haiku read for Claude: the part of input-router's own card that the strip draws. */
export type HandOff = {
  id: string
  session: string
  label: string
  before: number
  after: number | null
  usd: number | null
  startedAt: number
  phase: 'working' | 'done' | 'failed' | 'kept' | 'passed'
  state: string
  notes: string
  /** The notes file and the full text on disk, once written. */
  detail: string | null
  full: string | null
}

/** A subagent model-router moved to another model: the part of its own record that the strip draws. */
export type Move = { agentId: string; from: string; to: string; saved: number | null }

/** What Usage still needs of a row once it has left the list. */
export type Spent = Pick<Agent, 'id' | 'brand' | 'rounds' | 'pid' | 'tokens' | 'input' | 'cost'>

/** How one round of a helper ended, for the chat's line on it. */
export type Ending = Pick<Agent, 'name' | 'status' | 'step'>

/** Codex's plan limits, as its own log last reported them. */
export type Limits = { at: string; meters: { name: string; percent: number; resetsAt: string }[] }

declare module 'claude-code' {
  interface PluginState {
    'agentstrip': {
      agents: Shaped<Agent[]>
      now: number
      open: string[]
      isClosed: boolean
      gone: Shaped<Spent[]>
      codexLimits: Shaped<Limits>
      endings: Shaped<Record<string, Ending>>
      note: string
      freed: number
      tab: 'agents' | 'handoffs'
    }
    'input-router': { cards: HandOff[] }
    'model-router': { moves: Move[] }
  }
}
