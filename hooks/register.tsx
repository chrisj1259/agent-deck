import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, TurnStepChunk, TurnStepInput, TurnStepResult } from 'claude-code'

import type { Agent, Ending, HandOff, Limits, Spent } from '../types'
import { brandOf, CUT, isReport, type Seat, seatOf, taskOf, whyCut } from './helpers'
import { GLYPH, ICON, LOGO } from './icons'
import { logoOf } from './makers'
import {
  askedLine, BRAND, duration, flow, grouped, guestStep, guestsOf, handOffTotal, homeOf, isClaudes, isCutOff, isGuest, isLive, isRelay, isRunOf, isQuiet, limitsOf, lineOf, merge, modelName, movedLine, price, runError, sizeOf, slugOf, stamp,
  memoryOf, stepOf, timeOf, trim, usageOf, whenOf, whoOf,
} from './logic'
import { type Call, LIST, processesOf, strayId, straysOf, treeOf } from './scan'
import { drawEnding, drawTerminal } from './terminal'

const NAME = 'agentstrip'
// Heads its section in the app's side panel, beside Connectors and Usage.
const TITLE = 'Agents'
const GLANCE_ROWS = 6
const agentsAtom = atom({ plugin: 'agentstrip', key: 'agents' } as const, [] as Agent[], { shape: 'agents-2' })
const nowAtom = atom({ plugin: 'agentstrip', key: 'now' } as const, 0)
const openAtom = atom({ plugin: 'agentstrip', key: 'open' } as const, [] as string[])
const closedAtom = atom({ plugin: 'agentstrip', key: 'isClosed' } as const, false)
// Rows trimmed off the list, so Usage still counts the whole session.
const goneAtom = atom({ plugin: 'agentstrip', key: 'gone' } as const, [] as Spent[], { shape: 'gone-1' })
const NO_LIMITS: Limits = { at: '', meters: [] }
const limitsAtom = atom({ plugin: 'agentstrip', key: 'codexLimits' } as const, NO_LIMITS, { shape: 'limits-1' })
const tabAtom = atom({ plugin: 'agentstrip', key: 'tab' } as const, 'agents' as 'agents' | 'handoffs')
// When the local model was last taken out of memory; -1 while that is going on.
const freedAtom = atom({ plugin: 'agentstrip', key: 'freed' } as const, 0)
// Each round of a helper that failed or was stopped, by the call that asked for it.
const endingsAtom = atom({ plugin: 'agentstrip', key: 'endings' } as const, {} as Record<string, Ending>, { shape: 'endings-1' })
const noteAtom = atom({ plugin: 'agentstrip', key: 'note' } as const, '')

type $ = EngineInterface

let alerts: string[] = []
let isPolling = false
// The shell commands Claude ran, and the processes seen below this session: what an agent found in the process list is told by.
let calls: Call[] = []
const seen = new Map<string, number>()
// Rows whose Stop is under way: a second press would only report that the first one worked.
const stopping = new Set<string>()
let isFreeing = false
// For /strip-check: what came of the pane opening by itself, of the last Stop and of the last alert.
let autoOpen = 'not tried'
let lastStop = 'not pressed'
let lastAlert = 'none yet'
let lastReport = 'none drawn yet'
// The strip button the person moved to or clicked last.
let focused: string | undefined

// This mod only watches: a write that fails must never reach the work it watches.
const patch = ($: $, id: string, change: (a: Agent) => Partial<Agent>) =>
  update($, agentsAtom, list => list.map(a => (a.id === id ? { ...a, ...change(a) } : a))).catch(() => undefined)

/** Announces the rows that just ended. Only the poll ends a row, so each ending is told once. */
function announce($: $, ended: Agent[]) {
  const news = ended.filter(a => a.status === 'failed' || (a.status === 'done' && a.isBackground))
  if (news.length === 0) return
  const isFirst = alerts.length === 0
  alerts.push(...news.map(a => `${a.name} ${a.status === 'failed' ? 'failed' : 'finished'}`))
  // Several endings within 3 seconds make one alert.
  if (isFirst)
    $.clock.after(3000, async () => {
      const all = alerts
      alerts = []
      const text = all.length === 1 ? all[0] : `${all.length} agents ended: ${all.join(', ')}`
      if (!text || !all.length) return
      if (await $.store.get('isMuted').catch(() => false)) lastAlert = 'muted'
      else {
        const sent = await $.ui.notify(text).catch(err => ({ isSent: false as const, reason: String(err) }))
        lastAlert = sent.isSent ? `sent (${sent.channel})` : `shown in the app only: ${sent.reason}`
        // Claude Code 2.1.355 in the desktop app raises no notification for a mod; its toast does show.
        if (!sent.isSent && sent.reason === 'no-surface') $.ui.toast(text)
      }
    })
}

/** Every agent of the session once: a trimmed one that came back is counted from the list. */
async function spentRows($: $): Promise<Spent[]> {
  const list = await read($, agentsAtom)
  return [...list, ...(await read($, goneAtom)).filter(g => !list.some(a => a.id === g.id))]
}

async function add($: $, agent: Agent) {
  let dropped: Spent[] = []
  await update($, agentsAtom, list => {
    const old = list.find(a => a.id === agent.id)
    // A resumed agent keeps its row, its tokens and its first chat row. One that only waited for its helper is spawned again too, and keeps its clock.
    const row = old ? { ...old, ...agent, ...(isLive(old) ? { start: old.start } : {}), tokens: old.tokens, end: undefined, toolUseIds: [...old.toolUseIds, ...agent.toolUseIds] } : agent
    const all = [...list.filter(a => a !== old), row]
    const kept = trim(all)
    dropped = all.filter(a => !kept.includes(a)).map(({ id, brand, rounds, pid, tokens, input, cost }) => ({ id, brand, rounds, pid, tokens, input, cost }))
    return kept
  })
  if (dropped.length > 0) await update($, goneAtom, gone => [...gone.filter(g => !dropped.some(d => d.id === g.id)), ...dropped])
  await update($, nowAtom, () => agent.start)
  if (await read($, closedAtom)) autoOpen = 'skipped, you closed it'
  else {
    const opened = await $.ui.open({ id: NAME, title: TITLE, placement: 'widget' }).catch(err => ({ isPlaced: false as const, reason: String(err) }))
    autoOpen = opened.isPlaced ? 'shown' : `not shown: ${opened.reason}`
  }
}

const firstLine = (text: string) =>
  (text.split('\n').find(l => l.trim()) ?? '').replace(/[*_`#>]/g, '').trim().slice(0, 90)

// ---- Codex, Gemini, local and OpenRouter runs, read from the run folder that scripts/ask.py or openrouter.py writes ----

type Meta = { model?: string | null; rounds: { ok?: boolean; cost?: number | null; model?: string | null; error?: string | null; usage?: { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number } | null }[] }
const readMeta = async ($: $, dir: string): Promise<Meta | undefined> => {
  try {
    const meta = JSON.parse(await $.fs.read(`${dir}/meta.json`)) as Meta
    return Array.isArray(meta.rounds) ? meta : undefined
  } catch {
    return undefined
  }
}

async function findRun($: $, a: Agent, taken: Set<string>, list: readonly Agent[]) {
  const home = homeOf($.plugin.root)
  if (!home) return undefined
  const root = `${home}/.agentstrip/runs/${stamp(a.start).day}`
  const dirs = (await $.fs.list(root).catch(() => []))
    .filter(r => r.kind === 'dir' && isRunOf(r.name, a))
    .map(r => `${root}/${r.name}`)
    .sort()
    .filter(dir => !taken.has(dir))
  if (a.brand !== 'openrouter' || !a.model) return dirs[0]
  // One brief sent to two models at once gives folders alike but for the model, and the wrong one draws the wrong logo.
  const models = await Promise.all(dirs.map(async dir => (await readMeta($, dir))?.model))
  const mine = models.indexOf(a.model)
  if (mine >= 0) return dirs[mine]
  const others = list.filter(o => o.id !== a.id && o.brand === 'openrouter' && !o.runDir && isLive(o)).map(o => o.model)
  return dirs.find((_, i) => !others.includes(models[i] ?? ''))
}

const isWindows = ($: $) => /^[A-Za-z]:/.test($.plugin.root)

/** A live process's own group and command line, or nothing once it has ended. */
async function processOf($: $, pid: string) {
  const argv = isWindows($)
    ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`]
    : ['/bin/ps', '-o', 'pgid=,command=', '-p', pid]
  const out = (await $.process.run(argv).catch(() => undefined))?.stdout.trim()
  if (!out) return undefined
  if (isWindows($)) return { group: pid, command: out }
  const [, group, command = ''] = /^(\d+)\s+(.*)/s.exec(out) ?? []
  return { group, command }
}

/** Whether a process lives. PowerShell takes over half a second to start, too slow for a poll, so Windows asks tasklist. */
async function isAlive($: $, pid: string) {
  if (!isWindows($)) return Boolean(await processOf($, pid))
  const out = await $.process.run(['tasklist.exe', '/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']).catch(() => undefined)
  // No answer is not an ending.
  return out?.exitCode !== 0 || out.stdout.includes(`"${pid}"`)
}

/** Whether the run's own process still lives; a lock left by a crash does not count. */
async function isRunAlive($: $, dir: string) {
  for (const file of ['round.lock', 'host.pid']) {
    const pid = (await $.fs.read(`${dir}/${file}`).catch(() => '')).trim()
    if (/^\d+$/.test(pid) && (await isAlive($, pid))) return true
  }
  return false
}

async function lastStep($: $, dir: string, round: number) {
  const path = `${dir}/r${round}-events.jsonl`
  const size = (await $.fs.stat(path).catch(() => undefined))?.size
  return size ? guestStep(await $.fs.read(path, { offset: Math.max(0, size - 8000) }).catch(() => '')) : undefined
}

/** Ends only the guest; its launcher then records it and Claude hears of it. */
async function stopGuest($: $, a: Agent): Promise<string> {
  if (!a.runDir) return 'it is still starting. Try again in a moment.'
  const pid = (await $.fs.read(`${a.runDir}/round.lock`).catch(() => '')).trim()
  if (!/^\d+$/.test(pid)) return 'it has already ended.'
  const guest = await processOf($, pid)
  // A guest leads its own process group. Anything else may be Claude's own shell or a reused number.
  if (!guest || guest.group !== pid || !isGuest(guest.command, a.runDir)) return 'it is still starting. Try again in a moment.'
  const argv = isWindows($) ? ['taskkill.exe', '/PID', pid, '/T', '/F'] : ['/bin/kill', '-TERM', '--', `-${pid}`]
  const done = await $.process.run(argv).catch(err => ({ exitCode: 1, stderr: String(err) }))
  return done.exitCode === 0 ? '' : done.stderr || 'the system refused.'
}

async function pollGuests($: $, now: number) {
  const list = await read($, agentsAtom)
  const taken = new Set(list.flatMap(a => a.runDir ?? []))
  for (const a of list.filter(g => g.rounds !== undefined && isLive(g))) {
    const runDir = a.runDir ?? (await findRun($, a, taken, list))
    if (runDir) taken.add(runDir)
    const meta = runDir ? await readMeta($, runDir) : undefined
    if (!runDir || !meta) {
      // Which run it is cannot be told, so its plain Bash row is the honest one.
      if (now - a.start > 60_000) await update($, agentsAtom, all => all.filter(x => x.id !== a.id))
      continue
    }
    const round = meta.rounds[a.rounds ?? 0]
    const files = await $.fs.list(runDir).catch(() => [])
    const seen = Math.max(a.seen, ...files.filter(f => f.name.endsWith('-events.jsonl')).map(f => f.mtimeMs))
    const model = round?.model ?? meta.model ?? a.model
    const isDead = !round && now - a.start > 10_000 && !(await isRunAlive($, runDir))
    if (!round && !isDead) {
      const step = (await lastStep($, runDir, (a.rounds ?? 0) + 1)) ?? a.step
      if (runDir !== a.runDir || seen !== a.seen || model !== a.model || step !== a.step) await patch($, a.id, () => ({ runDir, seen, model, step }))
      continue
    }
    // The app's own Stop reaches the launcher without a word to this strip.
    const status = isDead || (!round?.ok && (a.isStopping || round?.error === 'It was stopped')) ? 'stopped' : round?.ok ? 'done' : 'failed'
    const answer = round?.ok ? (await $.fs.read(`${runDir}/r${(a.rounds ?? 0) + 1}-answer.md`).catch(() => '')).replace(/[#*`\s]+/g, ' ').trim().slice(0, 500) : ''
    const step = a.isStopping && status === 'stopped' ? a.step : isDead ? 'Ended early' : round?.ok ? answer || 'Answer ready' : runError(round?.error)
    // A follow-up round may report its whole conversation's tokens again, so only a first round's count is sure. Pi reports each round alone.
    const use = a.rounds === 0 || a.brand === 'local' ? round?.usage : undefined
    const spent = Number(use?.output_tokens) || 0
    // Codex counts reused text inside its input. Gemini reports it apart, so there is nothing to take off.
    const input = Math.max(0, (Number(use?.input_tokens) || 0) - (Number(use?.cached_input_tokens) || 0))
    const cost = typeof round?.cost === 'number' ? { cost: round.cost } : {}
    await patch($, a.id, x => ({ runDir, seen, model, status, step, end: now, tokens: x.tokens + spent, input: (x.input ?? 0) + input, ...cost }))
    announce($, [{ ...a, status }])
  }
}

// ---- Agents of Claude's Agent tool that another program answers (agents/*.md) ----

// Each agent's last answer, for when the engine asks the same turn for one more step.
const answers = new Map<string, { turnId: string; text: string }>()
// What each agent was asked last, and in which permission mode. The messages of an agent leave out what a follow-up asked.
const asked = new Map<string, { prompt?: string; isAuto: boolean }>()

/** Runs the launcher on what the agent was asked last. It never throws: a failed hook would let Claude's own model answer instead. */
async function runHelper($: $, agentId: string, seat: Seat): Promise<string> {
  const row = (await read($, agentsAtom)).find(a => a.id === agentId)
  const file = `${homeOf($.plugin.root) ?? ''}/.agentstrip/briefs/${row?.brief || agentId}.md`
  let out = ''
  let code: number | null = 1
  try {
    let prompt = asked.get(agentId)?.prompt
    if (prompt === undefined) {
      if (answers.has(agentId)) return (out = 'The follow-up did not arrive. Send it again.')
      const said = await $.session.messages({ agentId })
      if ('deny' in said) return (out = `Its task could not be read: ${said.deny}`)
      prompt = said.find(m => m.role === 'user' && m.text.trim())?.text ?? ''
    }
    // Used once: an old question must never be asked again as if it were the new one.
    asked.set(agentId, { isAuto: asked.get(agentId)?.isAuto ?? false })
    const { options, brief } = taskOf(prompt)
    if (seat === 'openrouter' && (answers.has(agentId) || row?.runDir)) return (out = 'An OpenRouter run has one round. Start a new agent, with all it needs in the prompt.')
    await $.fs.write(file, brief)
    const argv = [isWindows($) ? 'python' : 'python3', `${$.plugin.root}/scripts/${seat === 'openrouter' ? 'openrouter' : 'ask'}.py`, ...(seat === 'openrouter' ? [] : [seat]),
      ...options, '--brief', file, ...(row?.runDir && !options.some(o => o.startsWith('--run-dir')) ? ['--run-dir', row.runDir] : [])]
    // A deny rule of the person's for this command holds here too.
    const verdict = await $.tool.check({ tool: 'Bash', input: { command: argv.map(a => (/^[\w./:=-]+$/.test(a) ? a : JSON.stringify(a))).join(' ') } })
    if (verdict.decision === 'deny') return (out = `Not started: ${verdict.reason ?? 'your permission rules deny the command'}`)
    // Reading is what any subagent may do. For more, the person is asked, and only a command can ask them; auto mode has reviewed the prompt.
    if (verdict.decision !== 'allow' && !asked.get(agentId)?.isAuto && options.some(o => /^--(write|network)/.test(o)))
      return (out = 'Not started: --write and --network need the user\'s OK. Run the same with the ask.py command, which asks for it.')
    const run = $.process.spawn({ argv })
    let errors = ''
    for await (const piece of run) piece.stream === 'stderr' ? (errors += piece.text) : (out += piece.text)
    code = (await run.result).code
    // A short run can end before the poll finds its folder, and a follow-up needs it.
    const runDir = /\| run-dir: ([^\]\n]+)\]\s*$/.exec(out)?.[1]
    if (runDir) await patch($, agentId, () => ({ runDir: runDir.replace(/\\/g, '/') }))
    if (code !== 0) out = `${errors.trim()}\n${out.trim()}`.trim()
    // The folder is for a follow-up by command. This agent is asked again by itself.
    return out.trim().replace(/ \| run-dir: [^\]\n]+(?=\]$)/, '') || 'It gave no answer.'
  } catch (err) {
    return (out = whyCut(err))
  } finally {
    // The launcher removes it once copied. This is for one that never got that far.
    await $.fs.remove(file).catch(() => undefined)
    // A round the launcher did not record is one the poll cannot end.
    const now = await $.clock.now().catch(() => 0)
    const kept = code !== 0 && row?.runDir ? await readMeta($, row.runDir) : undefined
    if (code !== 0 && row) await patch($, agentId, a => ((a.runDir && (kept?.rounds.length ?? 1) > (a.rounds ?? 0)) || !isLive(a) ? {} : { status: out === CUT ? 'stopped' : 'failed', step: runError(out.replace(/^\w+\.py: /, '')), end: now }))
  }
}

/** One step of such an agent, answered without Claude's model. */
async function* helperStep($: $, e: TurnStepInput, agentId: string, seat: Seat): AsyncGenerator<TurnStepChunk, TurnStepResult> {
  const known = answers.get(agentId)?.turnId === e.turnId ? answers.get(agentId)!.text : undefined
  const text = known ?? (await runHelper($, agentId, seat))
  answers.set(agentId, { turnId: e.turnId, text })
  const base = { turnId: e.turnId, index: e.index, usage: null }
  // In auto mode only this tool delivers a report, unless the person's settings turned it off; elsewhere it does not exist.
  // If the guess is wrong, the engine asks for one more step.
  const isOff = /^(1|true|yes|on)$/i.test((await $.env.get('CLAUDE_CODE_DISABLE_SUBAGENT_HANDBACK').catch(() => '')) ?? '')
  if ((known === undefined) === (!isOff && Boolean(asked.get(agentId)?.isAuto))) {
    const [name, input] = ['SubagentHandback', { message: text }]
    yield { kind: 'tool', index: 0, id: `toolu_${e.turnId.replace(/-/g, '')}`, name }
    yield { kind: 'input', index: 0, json: JSON.stringify(input) }
    yield { kind: 'stop', stopReason: 'tool_use', usage: null }
    return { ...base, answer: '', toolUses: [{ name, input }], stopReason: 'tool_use' }
  }
  yield { kind: 'text', index: 0, text }
  yield { kind: 'stop', stopReason: 'end_turn', usage: null }
  return { ...base, answer: text, toolUses: [], stopReason: 'end_turn' }
}

// ---- Agents that a plain command started, found in the process list ----

const processes = async ($: $) =>
  processesOf((await $.process.run(isWindows($) ? LIST.windows : LIST.mac, { env: { LC_ALL: 'en_US.UTF-8' } }).catch(() => undefined))?.stdout ?? '')

async function pollStrays($: $, now: number) {
  const found = await processes($)
  // No list is not an ending.
  if (!found) return
  const alive = new Set(found.all.map(strayId))
  const ended = (await read($, agentsAtom)).filter(a => a.pid && isLive(a) && !alive.has(a.id))
  for (const a of ended) await patch($, a.id, () => ({ status: a.isStopping ? 'stopped' : 'done', step: 'Ended', end: now, isStopping: false }))
  announce($, ended.map(a => ({ ...a, status: a.isStopping ? 'stopped' : 'done' })))
  for (const { call, ...agent } of straysOf(found.root, found.all, calls, await read($, agentsAtom), seen, now))
    await add($, {
      ...agent,
      toolUseIds: call ? [call.id] : [],
      ...(call?.agentId ? { parentId: call.agentId } : {}),
      name: call?.name || `${BRAND[agent.brand]} run`,
      isBackground: true,
      status: 'running',
      step: 'Working',
      tokens: 0,
      seen: now,
    })
}

async function stopStray($: $, a: Agent): Promise<string> {
  const found = await processes($)
  if (!found) return 'the process list could not be read.'
  // The number and the start time together: a number alone may be another program's by now.
  if (!found.all.some(p => strayId(p) === a.id)) return 'it has already ended.'
  const argv = isWindows($) ? ['taskkill.exe', '/PID', a.pid!, '/T', '/F'] : ['/bin/kill', '-TERM', ...treeOf(found.all, a.pid!)]
  const done = await $.process.run(argv).catch(err => ({ exitCode: 1, stderr: String(err) }))
  return done.exitCode === 0 ? '' : done.stderr || 'the system refused.'
}

// ---- Timers ----

async function pollAgents($: $, now: number) {
  const infos = new Map((await $.agent.list()).map(i => [i.id, i]))
  const isSame = (await read($, agentsAtom)).every(a => merge(a, infos.get(a.id), now) === a)
  if (isSame) return
  let ended: Agent[] = []
  await update($, agentsAtom, list => {
    const merged = list.map(a => merge(a, infos.get(a.id), now))
    const all = merged.map((a, i) => (isLive(list[i]!) && a.status === 'done' && !infos.has(a.id) && isCutOff(merged, a, now) ? { ...a, status: 'stopped' as const } : a))
    ended = all.filter((a, i) => isLive(list[i]!) && !isLive(a))
    return all
  })
  announce($, ended)
}

/** Codex writes its plan limits to its own logs. Only the ends of the newest logs are read, and only the limits are kept. */
async function readCodexLimits($: $, now: number): Promise<Limits> {
  const home = homeOf($.plugin.root)
  let best = NO_LIMITS
  if (!home) return best
  // A log stays in the folder of the day it began. No limit outlives a week.
  const days = Array.from({ length: 8 }, (_, i) => stamp(now - i * 86_400_000).day)
  const files = (await Promise.all(days.map(async day => {
    const dir = `${home}/.codex/sessions/${day.slice(0, 4)}/${day.slice(4, 6)}/${day.slice(6)}`
    return (await $.fs.list(dir).catch(() => []))
      .filter(f => f.kind === 'file' && /^rollout-.*\.jsonl$/.test(f.name))
      .map(f => ({ ...f, path: `${dir}/${f.name}` }))
  }))).flat().sort((a, b) => b.mtimeMs - a.mtimeMs)
  // shortcut: 8 logs, the last 64 KB of each; raise it if the bars go missing while many Codex chats run at once.
  for (const f of files.slice(0, 8)) {
    // Nothing in a log is newer than its last write.
    if (best.at && Date.parse(best.at) >= f.mtimeMs) break
    const found = limitsOf(await $.fs.read(f.path, { offset: Math.max(0, f.size - 65_536), length: 65_536 }).catch(() => ''))
    if (found && found.at > best.at) best = found
  }
  return { ...best, meters: best.meters.filter(m => Date.parse(m.resetsAt) > now) }
}

async function measure($: $, now: number) {
  if (!(await spentRows($)).some(a => a.brand === 'codex')) return
  const limits = await readCodexLimits($, now)
  if (JSON.stringify(limits) === JSON.stringify(await read($, limitsAtom))) return
  await update($, nowAtom, () => now)
  await update($, limitsAtom, () => limits)
}

/** Keeps how a helper's round went wrong, with the conversation: a follow-up starts its row anew, and a resumed session has no rows. */
async function keepEndings($: $) {
  const kept = await read($, endingsAtom)
  // A run that a command started goes by that command's id, and the chat's line on it is the command's.
  const news = (await read($, agentsAtom)).filter(a =>
    a.rounds !== undefined && (a.status === 'failed' || a.status === 'stopped') && !a.id.startsWith(a.toolUseIds[0]!) && !(a.toolUseIds.at(-1)! in kept))
  if (news.length === 0) return
  const ended = Object.fromEntries(news.map(({ toolUseIds, name, status, step }) => [toolUseIds.at(-1)!, { name, status, step }]))
  await update($, endingsAtom, old => ({ ...old, ...ended }), { lasts: 'transcript' })
}

async function tick($: $, count: number) {
  if (isPolling) return
  isPolling = true
  try {
    const now = await $.clock.now()
    if ((await read($, agentsAtom)).some(isLive)) {
      await update($, nowAtom, () => now)
      await pollAgents($, now)
      if (count % 2 === 0) await pollGuests($, now)
    }
    await keepEndings($)
    // Reading the list takes 40 ms on a Mac and 700 ms on Windows, so it starts with the first command, and rests on Windows after an idle hour.
    const isDue = isWindows($) ? count % 5 === 0 && (now - (calls.at(-1)?.start ?? 0) < 3_600_000 || (await read($, agentsAtom)).some(a => a.pid && isLive(a))) : count % 2 === 0
    if (calls.length > 0 && isDue) await pollStrays($, now)
    if (count % 15 === 0) await measure($, now)
  } finally {
    isPolling = false
  }
}

/**
 * Tells whoever gets the agent's result that the person ended it, or Claude reads the ending as a failure.
 * Sent before the stop, so it is there when the ending wakes Claude; the words stay true if the stop is refused.
 */
async function tellStop($: $, a: Agent) {
  const text = `The user pressed Stop on "${a.name}" in agentstrip. If it ended early, that was their choice, not a failure, even where the system says it was stopped by Claude. Do not restart it unless they ask.`
  const message = { type: 'user' as const, content: [{ type: 'text' as const, text }] }
  const tell = (agentId?: string) => $.session.append({ message, ...(agentId ? { agentId } : {}) }).then(r => !r.deny, () => false)
  // A parent that has ended takes no message; the main chat then gets the result.
  if (!(a.parentId && (await tell(a.parentId)))) await tell()
}

async function stop($: $, id: string) {
  if (stopping.has(id)) return
  stopping.add(id)
  try {
    await stopOnce($, id)
  } finally {
    stopping.delete(id)
  }
}

async function stopOnce($: $, id: string) {
  const agent = (await read($, agentsAtom)).find(a => a.id === id)
  if (agent?.isStopping || (agent && !isLive(agent))) return
  lastStop = 'pressed, no answer yet'
  await update($, noteAtom, () => '')
  // Through the main conversation's own rules: a deny rule of the person's still holds.
  const viaClaude = async () => {
    const ran = await $.agent.call({ tool: 'TaskStop', input: { task_id: id } }).catch(err => ({ deny: String(err) }))
    return ran.deny ?? ('isError' in ran && ran.isError ? ran.text || 'it reported an error' : '')
  }
  if (agent) await tellStop($, agent)
  const why = agent?.pid ? await stopStray($, agent) : agent && !isClaudes(agent) ? await stopGuest($, agent) : await viaClaude()
  lastStop = why ? `refused: ${why}` : 'accepted'
  if (why) await update($, noteAtom, () => `Could not stop it: ${why} You can ask Claude to stop it.`)
  // The row says Stopped once the engine does.
  else await patch($, id, () => ({ isStopping: true }))
}

/** When a focused button goes away, the terminal puts the focus on the one now in its place without a word. A Stop reached so needs a second press. */
async function stopChosen($: $, id: string) {
  if (focused === `stop-${id}`) {
    await update($, noteAtom, () => '')
    return stop($, id)
  }
  focused = `stop-${id}`
  const name = (await read($, agentsAtom)).find(a => a.id === id)?.name
  await update($, noteAtom, () => `Press Stop again to stop "${name}".`)
}

async function toggle($: $, id: string) {
  await update($, noteAtom, () => '')
  await update($, openAtom, ids => (ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]))
}

/** Takes the local model out of memory. The launcher refuses while anything still uses it. */
async function freeLocal($: $): Promise<string> {
  if (isFreeing) return 'It is already being unloaded.'
  isFreeing = true
  await update($, noteAtom, () => '')
  await update($, freedAtom, () => -1)
  const ran = await $.process.run(['python3', `${$.plugin.root}/scripts/free.py`]).catch(err => ({ exitCode: 1, stdout: '', stderr: String(err) }))
  isFreeing = false
  const now = await $.clock.now()
  await update($, freedAtom, () => (ran.exitCode === 0 ? now : 0))
  if (ran.exitCode === 0) return `${ran.stdout.trim()}.`
  const why = `The local model was not unloaded: ${ran.stderr.trim().replace(/^free\.py: /, '') || 'no reason given'}.`
  await update($, noteAtom, () => why)
  return why
}

/** Shows a hand-off's text. A full result can be any file, a script too, so it is only pointed at, never opened. */
async function openFile($: $, path: string, how: '-t' | '-R') {
  const ran = await $.process.run(['/usr/bin/open', how, path]).catch(err => ({ exitCode: 1, stderr: String(err) }))
  if (ran.exitCode !== 0) await update($, noteAtom, () => `Could not open the file: ${ran.stderr.trim() || 'the system refused.'}`)
}

/** The agents model-router moved, by id. Empty without that mod. */
async function readMoves($: $) {
  const got = await $.state.get({ plugin: 'model-router', key: 'moves' } as const).catch(() => undefined)
  return new Map((got?.value ?? []).map(m => [m.agentId, m]))
}

async function view($: $, id?: string) {
  const { deny } = await $.ui.view(id ? { agentId: id } : {})
  if (deny) await update($, noteAtom, () => `Could not open the transcript: ${deny}`)
}

// A guest has no Claude transcript, so its chat row opens its details in the strip.
async function showInStrip($: $, id: string) {
  await update($, openAtom, ids => [...ids.filter(x => x !== id), id])
  await update($, tabAtom, () => 'agents')
  await update($, closedAtom, () => false)
  await $.ui.open({ id: NAME, title: TITLE })
}

// Neutral greys that match the app's card (3%) and separator (10%) in dark and light.
const FILL = 'rgba(128,128,128,0.07)'
/** The app's own picked tab: 28 px high, 8 px corners, 12 px sides (11 beside the clear border). */
const PICKED = { borderStyle: 'single', borderColor: 'rgba(128,128,128,0)', backgroundColor: 'rgba(128,128,128,0.25)', paddingX: 1.31, paddingY: 0 } as const
const LINE = 'rgba(128,128,128,0.22)'
const CLEAR = 'rgba(128,128,128,0)'
const SIDE = 1.42
/** One logo and its gap, so a helper starts under its parent's name. */
const STEP = 2.83
const TEXT_GLYPH = { down: '▾', right: '▸', arrow: '→' }

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'strip', description: 'Show or hide agentstrip. mute: turn its alerts off or on. free: take the local model out of memory', argumentHint: '[mute|free]' })
    await $.command.register({ name: 'strip-check', description: 'Print what agentstrip recorded, for testing' })
    let count = 0
    $.clock.every(1000, () => tick($, count++).catch(() => undefined))
    return started
  })

  // A clear or a resume brings another conversation, with none of these agents.
  on('session.load', async ($, e, next) => {
    const before = await $.session.id()
    const loaded = await next(e)
    if ((await $.session.id()) === before) return loaded
    alerts = []
    await update($, agentsAtom, () => []).catch(() => undefined)
    await update($, goneAtom, () => []).catch(() => undefined)
    await update($, limitsAtom, () => NO_LIMITS).catch(() => undefined)
    await update($, openAtom, () => []).catch(() => undefined)
    await update($, noteAtom, () => '').catch(() => undefined)
    return loaded
  }).catch(($, e, next) => next(e))

  // ---- What each agent does ----

  on('agent.spawn', async ($, e, next) => {
    const start = await $.clock.now()
    const seat = seatOf(e.subagentType)
    const ask = { prompt: e.prompt, isAuto: e.permissionMode === 'auto' }
    // A follow-up: before its turn begins.
    if (seat && e.resume) asked.set(e.resume.agentId, ask)
    const made = await next(e)
    if (seat && made.agentId && !e.resume && !answers.has(made.agentId)) asked.set(made.agentId, ask)
    if (made.deny === undefined && made.agentId && seat) {
      const old = (await read($, agentsAtom)).find(a => a.id === made.agentId)
      const before = old?.runDir ? await readMeta($, old.runDir) : undefined
      await add($, {
        id: made.agentId,
        toolUseIds: [e.tool_use_id],
        ...(e.parentAgentId ? { parentId: e.parentAgentId } : {}),
        brand: brandOf(seat),
        name: old?.name || e.description || `${BRAND[brandOf(seat)]} task`,
        model: taskOf(e.prompt).model || old?.model || '',
        isBackground: e.background === true,
        status: 'running',
        step: 'Working',
        tokens: 0,
        start,
        seen: start,
        // With its id in the name, no other run's folder can be taken for this one's.
        brief: old?.brief || slugOf(`${made.agentId.slice(0, 8)} ${e.description}`),
        rounds: before?.rounds.length ?? 0,
      }).catch(() => undefined)
    } else if (made.deny === undefined && made.agentId)
      await add($, {
        id: made.agentId,
        toolUseIds: [e.tool_use_id],
        ...(e.parentAgentId ? { parentId: e.parentAgentId } : {}),
        brand: /astra|codex|gpt/i.test(e.subagentType) ? 'codex' : 'claude',
        name: e.description || e.subagentType,
        model: made.model,
        ...(e.model ? { asked: e.model } : {}),
        isBackground: e.background === true,
        status: 'running',
        step: 'Starting',
        tokens: 0,
        start,
        seen: start,
      }).catch(() => undefined)
    return made
  })

  on('turn.step', async function* ($, e, next) {
    if (!e.agentId) return yield* next(e)
    const id = e.agentId
    const seat = seatOf((await $.agent.list()).find(a => a.id === id)?.type)
    if (seat) return yield* helperStep($, e, id, seat)
    const began = await $.clock.now()
    // A step of an ended agent means it was given more work.
    await patch($, id, a => ({ seen: began, step: 'Thinking', ...(isLive(a) ? {} : { status: 'running', start: began, end: undefined }) }))
    const done = yield* next(e)
    const seen = await $.clock.now()
    const tool = done.toolUses.at(-1)?.name
    await patch($, id, () => ({ seen, step: tool ? stepOf(tool) : firstLine(done.answer) || 'Finishing' }))
    return done
  })

  on('turn.complete', async ($, e, next) => {
    const line = firstLine(e.answer)
    if (e.agentId && line) await patch($, e.agentId, a => (isClaudes(a) ? { step: line } : {}))
    return next(e)
  })

  // Runs only once the command is allowed. The shells alone: a hook over every tool changes how some of them run.
  on('tool.run', { tool: /^(Bash|PowerShell)$/ }, async ($, e, next) => {
    // The PowerShell tool exists on Windows only, so its input is not in every machine's types.
    const { command, description } = e as { command: string; description?: string }
    const guests = guestsOf(command)
    const call: Call = { id: e.tool_use_id, command, name: description ?? '', start: await $.clock.now(), ...(e.agentId ? { agentId: e.agentId } : {}) }
    calls = [...calls.slice(-199), call]
    for (const [i, guest] of guests.entries()) {
      const start = await $.clock.now()
      const before = guest.runDir ? await readMeta($, guest.runDir) : undefined
      await add($, {
        id: `${e.tool_use_id}-${i}`,
        toolUseIds: [e.tool_use_id],
        ...(e.agentId ? { parentId: e.agentId } : {}),
        brand: guest.brand,
        // Claude's own words for the command tell two Codex rows apart; one command with two guests has only one.
        name: (guests.length === 1 && description) || (guest.brand === 'local' || guest.brand === 'openrouter' ? `${BRAND[guest.brand]} task` : `${BRAND[guest.brand]} second opinion`),
        model: guest.model,
        isBackground: true,
        status: 'running',
        step: 'Working',
        tokens: 0,
        start,
        seen: start,
        ...(guest.runDir ? { runDir: guest.runDir } : {}),
        brief: guest.brief,
        rounds: before?.rounds.length ?? 0,
      }).catch(() => undefined)
    }
    return next(e).finally(async () => { call.end = await $.clock.now().catch(() => call.start) })
  }).catch(($, e, next) => next(e))

  // ---- Commands and presses ----

  on('command.run', { command: 'strip' }, async ($, e) => {
    if (e.args.trim().toLowerCase() === 'mute') {
      const isMuted = !(await $.store.get('isMuted'))
      await $.store.set('isMuted', isMuted)
      return { text: isMuted ? 'agentstrip alerts are off. Type /strip mute to turn them on.' : 'agentstrip alerts are on.', isTextDisplayOnly: true }
    }
    if (e.args.trim().toLowerCase() === 'free')
      return { text: isWindows($) ? 'Local models need macOS for now.' : await freeLocal($), isTextDisplayOnly: true }
    const isOpen = (await $.ui.panes()).some(p => p.id === NAME && p.isPlaced)
    await update($, closedAtom, () => isOpen)
    if (isOpen) await $.ui.close({ id: NAME })
    else await $.ui.open({ id: NAME, title: TITLE })
    return { text: isOpen ? 'agentstrip closed.' : 'agentstrip opened.', isTextDisplayOnly: true }
  })

  on('command.run', { command: 'strip-check' }, async $ => {
    const list = await read($, agentsAtom)
    const now = await $.clock.now()
    const moves = await readMoves($)
    const rows = list.map(a =>
      [a.name, a.brand, a.status, `model ${a.model || 'unknown'}`, `asked ${a.asked ?? '-'}`, `${flow(a.tokens, a.input) || 'no tokens yet'}`,
        timeOf(list, a, now), a.parentId ? 'nested' : 'top', lineOf(list, a), ...(moves.has(a.id) ? [movedLine(moves.get(a.id)!)] : [])].join(' | '))
    const usage = usageOf(await spentRows($)).map(u => `${u.name} ${u.facts}${u.relay && ` (Claude relay: ${u.relay})`}`).join(', ')
    const limits = (await read($, limitsAtom)).meters.map(m => `${m.name} ${m.percent}%`).join(', ')
    const { version } = await $.session.version()
    return {
      isTextDisplayOnly: true,
      text: [`agentstrip 0.13.1 on Claude Code ${version}`, `Agents: ${list.length}`, ...rows,
        `Usage: ${usage || 'none'}`, `Codex limits: ${limits || 'none'}`,
        `Opened by itself: ${autoOpen}`, `Last stop: ${lastStop}`, `Last alert: ${lastAlert}`, `Last helper report: ${lastReport}`,
        `Note: ${(await read($, noteAtom)) || 'none'}`].join('\n'),
    }
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === NAME && e.origin.kind === 'person') await update($, closedAtom, () => true)
    return next(e)
  })

  on('ui.focus', { requestId: NAME }, async ($, e, next) => {
    const moved = await next(e)
    if (!moved.deny) focused = e.element
    return moved
  })

  // ---- The pane ----

  // Sizes copy the app's own Background tasks pane: 44 px cards, 36 px inner rows, 12 px sides, 32 px between sections.
  // Widths count characters (about 8.5 px), heights count lines (20 px), vertical spacing counts half lines.

  on('ui.render', { component: 'Pane', requestId: NAME }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Text, Button } = els
    const Svg = 'Svg' in els ? els.Svg : undefined
    const list = await read($, agentsAtom)
    const now = await read($, nowAtom)
    const open = await read($, openAtom)
    const usage = usageOf(await spentRows($))
    const limits = await read($, limitsAtom)
    const note = await read($, noteAtom)
    const memory = memoryOf(list, await read($, freedAtom), now)
    const { running, finished } = grouped(list)
    const sid = await $.session.id().catch(() => '')
    const cards = await $.state.get({ plugin: 'input-router', key: 'cards' } as const).catch(() => undefined)
    const handOffs = (cards?.value ?? []).filter(c => c.session === sid).reverse()
    const moves = await readMoves($)
    // Without input-router there is nothing to switch to, so no tabs.
    const isHandOffs = handOffs.length > 0 && (await read($, tabAtom)) === 'handoffs'

    if (e.surface === 'terminal') {
      return drawTerminal($.ui.resolve(e), {
        list, now, open, usage, limits, note, memory, handOffs, isHandOffs, moves,
        isInline: e.props.placement === 'inline', canOpenFiles: !isWindows($), isViewing: !!e.props.view.agentId,
        toggle: id => toggle($, id), free: () => freeLocal($),
        // Without the keyboard the press is a click, and a click means what it hits.
        stop: id => (e.props.isFocused ? stopChosen($, id) : stop($, id)), view: id => view($, id),
        pick: tab => update($, tabAtom, () => tab), openFile: (path, how) => openFile($, path, how),
      })
    }

    const glyph = (kind: keyof typeof GLYPH) =>
      Svg ? <Svg source={GLYPH[kind]} alt="" width={12} height={12} /> : <Text dimColor>{TEXT_GLYPH[kind]}</Text>
    const line = <Box height={0.05} marginX={SIDE} backgroundColor={LINE} />
    // A round border is the one way to get the app's 12 px corners; it stays clear so only the fill shows.
    const card = Svg ? { borderStyle: 'round', borderColor: CLEAR, backgroundColor: FILL, paddingX: 0, paddingY: 0, overflow: 'hidden' } as const : {}

    const row = ({ agent: a, depth }: { agent: Agent; depth: number }) => {
      const isOpen = open.includes(a.id)
      const live = isLive(a)
      const who = whoOf(a)
      const quiet = isQuiet(list, a, now)
      const tone = quiet ? 'warning' : a.status === 'failed' ? 'error' : undefined
      const time = a.status === 'failed' ? 'Failed' : a.status === 'stopped' ? 'Stopped' : timeOf(list, a, now)
      const canStop = live && a.isBackground && !a.isStopping
      const left = SIDE + depth * STEP
      const facts = [
        live ? '' : who,
        a.status === 'failed' || a.status === 'stopped' ? duration((a.end ?? now) - a.start) : '',
        isRelay(a) && (a.tokens || a.input) ? `Relay ${flow(a.tokens, a.input)}` : flow(a.tokens, a.input),
        a.cost ? price(a.cost) : '',
      ].filter(Boolean).join(' · ')
      const move = moves.get(a.id)
      const notes = [
        move ? movedLine(move) : '',
        isRelay(a) ? `Relayed by ${modelName(a.model)}.` : '',
        a.asked && modelName(a.asked) !== modelName(a.model) ? `You asked for ${modelName(a.asked)}; it ran on ${modelName(a.model)}.` : '',
        askedLine(a),
      ].filter(Boolean).join(' ')
      return (
        <Box key={`row-${a.id}`} flexDirection="column">
          {depth > 0 && line}
          {/* The app shrinks a card to its text unless its parent is a column. Stop lies over the row, so the hover fills the card. */}
          <Box flexDirection="column">
              <Button key={`open-${a.id}`} plain label={`${a.name}, ${who}, details`} onPress={() => toggle($, a.id)}>
                <Box flexDirection="row" gap="xs" alignItems="center" width="100%" minHeight={depth ? 1.8 : 2.2}
                  paddingLeft={left} paddingRight={canStop ? 5.6 : SIDE} paddingY={live ? (depth ? 0.6 : 0.8) : 0}>
                  {Svg && <Svg source={logoOf(a)} alt={a.brand === 'openrouter' ? whoOf(a) : BRAND[a.brand]} width={16} height={16} />}
                  <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
                    <Box flexDirection="row" gap={0.6} alignItems="center" minWidth={0}>
                      <Box flexShrink={1} minWidth={0}>
                        <Text wrap="truncate-end" {...(depth ? { size: 'footnote' } : live ? { weight: 'medium' } : {})}>{a.name}</Text>
                      </Box>
                      <Box flexShrink={0}>{glyph(isOpen ? 'down' : 'right')}</Box>
                    </Box>
                    {live && <Text size="footnote" dimColor wrap="truncate-end">{`${who} · ${lineOf(list, a)}`}</Text>}
                  </Box>
                  <Box flexShrink={0}>
                    <Text size="footnote" tabular {...(tone ? { color: tone } : { dimColor: true })}>{time}</Text>
                  </Box>
                </Box>
              </Button>
            {canStop && (
              <Box position="absolute" right={0.7} top={depth ? 0.65 : 0.83}>
                <Button key={`stop-${a.id}`} plain label="Stop" onPress={() => stop($, a.id)}>
                  <Text size="footnote" dimColor>Stop</Text>
                </Button>
              </Box>
            )}
          </Box>
          {isOpen && (
            <Box flexDirection="column" gap={0.4} paddingLeft={left + STEP} paddingRight={SIDE} paddingTop={live ? 0.4 : 0} paddingBottom={1.2}>
              {!live && <Text size="footnote" maxLines={6}>{`${a.status === 'stopped' ? 'Last step: ' : ''}${lineOf(list, a)}`}</Text>}
              {facts && <Text size="footnote" dimColor tabular>{facts}</Text>}
              {notes && <Text size="footnote" dimColor>{notes}</Text>}
            </Box>
          )}
          {isOpen && isClaudes(a) && line}
          {isOpen && isClaudes(a) && (
            <Button key={`view-${a.id}`} plain label={`View transcript of ${a.name}`} onPress={() => view($, a.id)}>
              <Box flexDirection="row" gap={0.6} alignItems="center" width="100%" height={1.8} paddingLeft={left + STEP} paddingRight={SIDE}>
                <Text size="footnote" dimColor>View transcript</Text>
                {glyph('arrow')}
              </Box>
            </Button>
          )}
        </Box>
      )
    }

    const title = (words: string, count: number) => (
      <Box flexDirection="row" gap={0.5} height={1} alignItems="center">
        <Text size="footnote" dimColor>{words}</Text>
        <Text size="footnote" dimColor tabular>{String(count)}</Text>
      </Box>
    )
    // A family is a top row and its helpers. It shares one card.
    const families = (rows: ReturnType<typeof grouped>['running']) => {
      const all: (typeof rows)[] = []
      for (const r of rows) r.depth === 0 || !all.length ? all.push([r]) : all[all.length - 1]!.push(r)
      return all
    }
    // The app's side panel gives a pane its small form, under its own heading and beside its own Usage.
    if (e.props.placement === 'widget') {
      const rows = [...running, ...finished]
      return (
        <Box flexDirection="column">
          {rows.length === 0 && <Text dimColor>No agents yet</Text>}
          {rows.slice(0, GLANCE_ROWS).map(({ agent: a, depth }) => {
            const tone = isQuiet(list, a, now) ? 'warning' : a.status === 'failed' ? 'error' : undefined
            return (
              <Box key={`glance-${a.id}`} flexDirection="row" gap="xs" alignItems="center" width="100%" height={Svg ? 1.6 : 1} paddingLeft={depth * STEP}>
                {Svg && <Svg source={logoOf(a)} alt={a.brand === 'openrouter' ? whoOf(a) : a.brand} width={16} height={16} />}
                <Box flexGrow={1} flexShrink={1} minWidth={0}><Text wrap="truncate-end" {...(isLive(a) ? {} : { dimColor: true })}>{a.name}</Text></Box>
                <Box flexShrink={0}>
                  <Text size="footnote" tabular {...(tone ? { color: tone } : { dimColor: true })}>
                    {a.status === 'failed' ? 'Failed' : a.status === 'stopped' ? 'Stopped' : timeOf(list, a, now)}
                  </Text>
                </Box>
              </Box>
            )
          })}
          {rows.length > GLANCE_ROWS && <Text dimColor>{`${rows.length - GLANCE_ROWS} more`}</Text>}
        </Box>
      )
    }

    const familyCards = (all: ReturnType<typeof families>) =>
      all.map(f => <Box key={`card-${f[0]!.agent.id}`} flexDirection="column" {...card}>{f.map(row)}</Box>)

    const tab = (key: 'agents' | 'handoffs', words: string) => {
      const isOn = isHandOffs === (key === 'handoffs')
      return (
        <Button key={`tab-${key}`} plain label={isOn ? `${words}, selected` : words} onPress={() => update($, tabAtom, () => key)}>
          <Box height={1.4} alignItems="center" {...(isOn && Svg ? PICKED : { paddingX: SIDE })}>
            <Text {...(Svg || isOn ? {} : { dimColor: true })}>{words}</Text>
          </Box>
        </Button>
      )
    }

    const handOff = (c: HandOff) => {
      const isOpen = open.includes(`h-${c.id}`)
      const isReading = c.phase === 'working'
      const time = isReading ? 'Reading' : c.phase === 'failed' ? 'Failed' : new Date(c.startedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
      const cost = c.usd === null ? '' : price(c.usd)
      return (
        <Box key={`hand-${c.id}`} flexDirection="column" {...card}>
          <Box flexDirection="column">
            <Button key={`hand-open-${c.id}`} plain label={`${c.label}, details`} onPress={() => toggle($, `h-${c.id}`)}>
              <Box flexDirection="row" gap="xs" alignItems="center" width="100%" minHeight={2.2} paddingX={SIDE} paddingY={0.8}>
                <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
                  <Box flexDirection="row" gap={0.6} alignItems="center" minWidth={0}>
                    <Box flexShrink={1} minWidth={0}><Text wrap="truncate-end">{c.label}</Text></Box>
                    <Box flexShrink={0}>{glyph(isOpen ? 'down' : 'right')}</Box>
                  </Box>
                  <Text size="footnote" dimColor tabular wrap="truncate-end">{sizeOf(c)}</Text>
                </Box>
                <Box flexShrink={0}>
                  <Text size="footnote" tabular {...(c.phase === 'failed' ? { color: 'error' } : { dimColor: true })}>{time}</Text>
                </Box>
              </Box>
            </Button>
          </Box>
          {isOpen && (
            <Box flexDirection="column" gap={0.4} paddingX={SIDE} paddingBottom={1.2}>
              {c.notes && <Text size="footnote" maxLines={12}>{c.notes}</Text>}
              <Text size="footnote" dimColor>{[c.state, cost && `Haiku ${cost}`].filter(Boolean).join(' · ')}</Text>
              {(c.detail || c.full) && !isWindows($) && (
                <Box flexDirection="row" gap={1.2}>
                  {c.detail && <Button key={`hand-notes-${c.id}`} plain label="Open notes" onPress={() => openFile($, c.detail!, '-t')}><Text size="footnote" dimColor>Open notes</Text></Button>}
                  {c.full && <Button key={`hand-full-${c.id}`} plain label="Show full text in Finder" onPress={() => openFile($, c.full!, '-R')}><Text size="footnote" dimColor>Show full text in Finder</Text></Button>}
                </Box>
              )}
            </Box>
          )}
        </Box>
      )
    }

    const ended = families(finished)
    const isFolded = open.includes('fold-Finished')
    const shown = open.includes('all-Finished') ? ended : ended.slice(0, 5)
    return (
      <Box flexDirection="column" gap={handOffs.length > 0 ? 1.6 : 3.2}>
        {handOffs.length > 0 && (
          <Box flexDirection="row">{tab('agents', 'Agents')}{tab('handoffs', 'Hand-offs')}</Box>
        )}
        <Box flexDirection="column" gap={3.2}>
        {isHandOffs && (
          <Box flexDirection="column" gap="xs">
            <Box flexDirection="row" gap="xs" justifyContent="space-between" height={1} alignItems="center">
              <Box flexShrink={0}>{title('Read by Haiku', handOffs.length)}</Box>
              <Box flexShrink={1} minWidth={0}><Text size="footnote" dimColor tabular wrap="truncate-end">{handOffTotal(handOffs)}</Text></Box>
            </Box>
            {(open.includes('all-hand') ? handOffs : handOffs.slice(0, 8)).map(handOff)}
            {!open.includes('all-hand') && handOffs.length > 8 && (
              <Box flexDirection="row">
                <Button key="all-hand" plain dimColor onPress={() => toggle($, 'all-hand')}>{`Show ${handOffs.length - 8} more`}</Button>
              </Box>
            )}
          </Box>
        )}
        {!isHandOffs && list.length === 0 && (
          <Box justifyContent="center" paddingTop={3}><Text dimColor>No agents yet. They appear here when Claude starts one.</Text></Box>
        )}
        {note && <Text size="footnote" color="error">{note}</Text>}
        {!isHandOffs && running.length > 0 && (
          <Box flexDirection="column" gap="xs">
            {title('Running', running.length)}
            {familyCards(families(running))}
          </Box>
        )}
        {!isHandOffs && finished.length > 0 && (
          <Box flexDirection="column" gap="xs">
            <Box flexDirection="row" marginLeft={-0.7}>
              <Button key="fold-Finished" plain label={`Finished, ${finished.length}`} onPress={() => toggle($, 'fold-Finished')}>
                <Box flexDirection="row" gap={0.6} alignItems="center" paddingX={0.7}>
                  {title('Finished', finished.length)}
                  {glyph(isFolded ? 'right' : 'down')}
                </Box>
              </Button>
            </Box>
            {!isFolded && familyCards(shown)}
            {!isFolded && shown.length < ended.length && (
              <Box flexDirection="row">
                <Button key="all-Finished" plain dimColor onPress={() => toggle($, 'all-Finished')}>{`Show ${ended.length - shown.length} more`}</Button>
              </Box>
            )}
          </Box>
        )}
        {!isHandOffs && usage.length > 0 && (
          <Box flexDirection="column" gap="xs">
            <Box height={1} alignItems="center"><Text size="footnote" dimColor>Usage</Text></Box>
            {usage.map(u => (
              <Box key={`usage-${u.brand}`} flexDirection="column" {...card}>
                <Box flexDirection="column" gap={1.2} paddingX={SIDE} paddingY={0.8}>
                  <Box flexDirection="row" gap="xs" alignItems="center">
                    {Svg && <Svg source={LOGO[u.brand]} alt="" width={16} height={16} />}
                    <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
                      <Text>{u.name}</Text>
                      <Text size="footnote" dimColor tabular>{u.facts}</Text>
                      {u.relay && <Text size="footnote" dimColor tabular>{`Claude relay: ${u.relay}`}</Text>}
                    </Box>
                    {u.brand === 'local' && memory === 'Unload model' && (
                      <Button key="free" plain label="Unload the local model from memory" onPress={() => freeLocal($)}><Text size="footnote">{memory}</Text></Button>
                    )}
                    {u.brand === 'local' && memory && memory !== 'Unload model' && <Text size="footnote" dimColor>{memory}</Text>}
                  </Box>
                  {u.brand === 'codex' && limits.meters.map(m => (
                    <Box key={m.name} flexDirection="column" gap={0.8}>
                      <Box flexDirection="row" gap="xs">
                        <Box flexGrow={1} flexShrink={0}><Text size="footnote">{m.name}</Text></Box>
                        <Box flexShrink={1} minWidth={0}><Text size="footnote" dimColor tabular wrap="truncate-end">{whenOf('Resets', m.resetsAt, now)}</Text></Box>
                        <Text size="footnote" tabular>{`${m.percent}%`}</Text>
                      </Box>
                      <Box height={0.2}>
                        <Box width="100%" height={0.2} {...card} backgroundColor="rate_limit_empty" />
                        {m.percent > 0 && (
                          <Box position="absolute" top={0} left={0} width={`${Math.min(100, m.percent)}%`} height={0.2} {...card} backgroundColor="rate_limit_fill" />
                        )}
                      </Box>
                    </Box>
                  ))}
                  {/* A relay may leave no log, so the last report can be older than the last run. */}
                  {u.brand === 'codex' && limits.meters.length > 0 && (
                    <Text size="footnote" dimColor tabular>{whenOf('Limits last reported', limits.at, now)}</Text>
                  )}
                </Box>
              </Box>
            ))}
          </Box>
        )}
        </Box>
      </Box>
    )
  })

  // ---- The row in the chat ----

  // Claude reads a helper's report and tells what matters, and the strip keeps the answer, so the chat does not show it too.
  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    const { task } = e.props
    if (e.surface === 'terminal' && task?.toolUseId && task.status === 'completed') {
      // Older rounds and a resumed session are no longer in the list, so this has them all.
      const a = (await read($, endingsAtom))[task.toolUseId]
      if (a) return drawEnding($.ui.resolve(e), a, task.durationMs === undefined ? '' : duration(task.durationMs))
    }
    if (e.props.isExpanded || !e.props.from || !isReport(e.props.from.name, e.props.text)) return next(e)
    lastReport = `hidden (${e.surface})`
    const { Box } = $.ui.resolve(e)
    return <Box />
  })

  // The terminal's own agent list under the prompt: in a narrow window it is all there is until /strip.
  on('ui.render', { component: 'AgentRow' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || !seatOf(e.props.type)) return next(e)
    const list = await read($, agentsAtom)
    const a = list.find(a => a.id === e.props.id)
    return next(a ? { ...e, props: { ...e.props, label: `${a.name} · ${whoOf(a)} · ${lineOf(list, a)}` } } : e)
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.surface !== 'desktop' || e.props.isExpanded) return next(e)
    const isShell = e.props.tool === 'Bash' || e.props.tool === 'PowerShell'
    if (e.props.tool !== 'Agent' && !isShell) return next(e)
    if (isShell && guestsOf(String((e.props.input as { command?: unknown })?.command)).length === 0) return next(e)
    const list = await read($, agentsAtom)
    const rows = list.filter(a => a.toolUseIds.includes(e.props.tool_use_id))
    if (rows.length === 0) return next(e)
    // Only a live row follows the clock, so an old chat does not redraw each second.
    const now = rows.some(isLive) ? await read($, nowAtom) : 0
    const { Box, Text, Button, Svg } = $.ui.resolve(e)
    return (
      <Box flexDirection="column" width="100%">
        {rows.map(a => {
          const quiet = isQuiet(list, a, now)
          const tone = quiet ? 'warning' : a.status === 'failed' ? 'error' : undefined
          const kind = quiet ? 'quiet' : a.status
          return (
            <Button key={`chat-${a.id}`} plain label={`${a.name}, ${timeOf(list, a, now)}`}
              onPress={() => (isClaudes(a) ? view($, a.id) : showInStrip($, a.id))}>
              <Box flexDirection="row" gap={1} alignItems="center" width="100%">
                <Svg source={logoOf(a)} alt={a.brand === 'openrouter' ? whoOf(a) : a.brand} width={16} height={16} />
                <Box flexShrink={1} minWidth={0}><Text wrap="truncate-end">{a.name}</Text></Box>
                <Box flexGrow={1} flexShrink={100} minWidth={0}>
                  <Text size="footnote" dimColor wrap="truncate-end">
                    {a.brand === 'antigravity' ? lineOf(list, a) : `${whoOf(a)} · ${lineOf(list, a)}`}
                  </Text>
                </Box>
                <Box flexShrink={0}>
                  <Text size="footnote" tabular {...(tone ? { color: tone } : { dimColor: true })}>{timeOf(list, a, now)}</Text>
                </Box>
                <Svg source={ICON[kind]} alt={kind} width={16} height={16} />
              </Box>
            </Button>
          )
        })}
      </Box>
    )
  })
}
