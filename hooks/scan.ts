import type { Agent } from '../types'
import { isLive } from './logic'

/** One line of the system's process list. `group` is its process group, which Windows does not have. */
export type Proc = { pid: string; parent: string; group: string; began: number; command: string }

/** A shell command Claude ran. `end` is when the call returned, which a background command does at once. */
export type Call = { id: string; agentId?: string; command: string; name: string; start: number; end?: number }

/** What prints the process list, after a line with the pid of the Claude Code process that asks. */
export const LIST = {
  mac: ['/bin/sh', '-c', 'echo $PPID; exec /bin/ps -axww -o pid=,ppid=,pgid=,lstart=,command='],
  windows: ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', [
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
    "$all=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,CommandLine",
    '($all|?{$_.ProcessId -eq $PID}).ParentProcessId',
    "$all|?{$_.CommandLine -and $_.CreationDate}|%{\"$($_.ProcessId) $($_.ParentProcessId) 0 $(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()) $($_.CommandLine -replace '[\\r\\n]+',' ')\"}",
  ].join(';')],
}

export function processesOf(out: string): { root: string; all: Proc[] } | undefined {
  const [first = '', ...lines] = out.split(/\r?\n/)
  const all = lines.flatMap(line => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d{13}|\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(.*)$/.exec(line)
    if (!m) return []
    const [, pid, parent, group, at, command] = m as unknown as string[]
    return [{ pid: pid!, parent: parent!, group: group!, began: /^\d{13}$/.test(at!) ? Number(at) : Date.parse(at!), command: command! }]
  })
  const root = first.trim()
  return all.some(p => p.pid === root) ? { root, all } : undefined
}

// The program itself, by its full path or after an interpreter. A shell that only names one in its -c text is not it.
const PROGRAM = /^(?:(?:"[^"]*[\\/])?(?:[^\s"]*[\\/])?(?:node|sh|bash|zsh|env)(?:\.exe)?"?\s+)?"?(?:(?:\/|[A-Za-z]:[\\/])(?:(?! -)[^"])*?[\\/])?(codex-companion|codex|agy|gemini|claude)(?:\.exe|\.js|\.mjs)?"?\s+(.*)$/

/** Which agent a command line is, if it is one at work: not a login, a server, a test or an app that is only open. */
export function agentOf(command: string): Pick<Agent, 'brand' | 'model'> | undefined {
  const [, program, args = ''] = PROGRAM.exec(command) ?? []
  if (!program) return undefined
  if (program === 'codex') {
    const sub = /(?:^|\s)(exec|e|review|app-server|mcp-server|mcp|plugin|debug|login|logout|features|completion|sandbox|update|apply|resume|cloud)(?=\s|$)/.exec(args)?.[1]
    if (!sub || !['exec', 'e', 'review'].includes(sub)) return undefined
  } else if (program === 'codex-companion') {
    if (!/^(task|review|adversarial-review)/.test(args)) return undefined
  } else if (!/(?:^|\s)(?:-p|--print|--prompt)(?=[\s=]|$)/.test(args)) return undefined
  const model = /(?:^|\s)(?:-m|--model)[\s=]"?([^\s"]+)/.exec(args)?.[1] ?? ''
  if (program === 'claude') return { brand: 'claude', model }
  if (program === 'agy' || program === 'gemini') return { brand: 'antigravity', model }
  if (/model_provider="?openrouter\b/.test(args)) return { brand: 'openrouter', model }
  return { brand: /(?:^|\s)--oss(?=\s|$)|model_provider="?local"?/.test(args) ? 'local' : 'codex', model }
}

// ps writes a line break as \012.
const letters = (text: string) => text.replace(/\\0\d\d/g, '').replace(/\W+/g, '')

export const strayId = (p: Proc) => `pid-${p.pid}-${p.began}`

/**
 * The agent programs this session started, however it did, that no row stands for yet.
 * `seen` holds when each process below the session was last there: one that was cut loose is known by its group or lost parent.
 */
export function straysOf(root: string, all: Proc[], calls: readonly Call[], rows: readonly Agent[], seen: Map<string, number>, now: number) {
  const byPid = new Map(all.map(p => [p.pid, p]))
  const above = (p: Proc) => {
    const chain: Proc[] = []
    for (let q = byPid.get(p.parent); q && q.pid !== root && q.pid !== '1' && q !== p && !chain.includes(q); q = byPid.get(q.parent)) chain.push(q)
    return chain
  }
  const isBelow = (p: Proc, chain: Proc[]) => (chain.at(-1) ?? p).parent === root
  for (const p of all) if (p.pid !== root && isBelow(p, above(p))) seen.set(p.pid, now)

  return all.flatMap(p => {
    const agent = p.pid === root ? undefined : agentOf(p.command)
    if (!agent) return []
    const chain = above(p)
    // Its own helpers and the wrapper it came in are one agent.
    if (chain.some(q => agentOf(q.command))) return []
    const top = chain.at(-1) ?? p
    // The list gives whole seconds, and a shell takes a moment to start.
    const isDuring = (c: Call, at: number) => at >= c.start - 1500 && at <= (c.end ?? now) + 1500
    const wasOurs = (pid: string) => top.began <= (seen.get(pid) ?? -Infinity) + 5000
    const isLoose = !isBelow(p, chain)
    const isOrphan = top.parent === '1' || !byPid.has(top.parent)
    // shortcut: another session's agent cut loose in the same second as a call here shows in both; compare more if that turns up.
    if (isLoose && !(isOrphan && (wasOurs(p.group) || wasOurs(top.parent) || calls.some(c => isDuring(c, top.began))))) return []
    const near = calls.filter(c => (isLoose ? isDuring(c, top.began) : Math.abs(top.began - c.start) < 3000))
    // Of several calls in the same moment, no name is better than a wrong one.
    const call = near.find(c => chain.some(q => letters(q.command).includes(letters(c.command)))) ?? (near.length === 1 ? near[0] : undefined)
    const isShown = rows.some(r =>
      r.id === strayId(p)
      // The gpt-astra kind of helper is itself the Codex row.
      || (r.id === call?.agentId && r.brand === agent.brand && r.brand !== 'claude')
      // A run of ask.py, local.py or openrouter.py: its folder is in the command. Until the folder is known, wait for it.
      || (r.rounds !== undefined && r.brand === agent.brand && (isLive(r) || (r.end ?? 0) >= p.began)
        && (!r.runDir || p.command.replace(/\\/g, '/').toLowerCase().includes(r.runDir.toLowerCase()))))
    return isShown ? [] : [{ ...agent, id: strayId(p), pid: p.pid, start: p.began, call }]
  })
}

/** A process and everything below it, the deepest first. */
export function treeOf(all: readonly Proc[], pid: string): string[] {
  return [...all.filter(p => p.parent === pid && p.pid !== pid).flatMap(p => treeOf(all, p.pid)), pid]
}
