import type { AgentInfo, On, TurnStepResult } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { Agent, HandOff } from '../types'
import { LOGO } from './icons'
import { logoOf, MAKER } from './makers'
import { isReport, seatOf, taskOf, whyCut } from './helpers'
import { askedLine, duration, flow, guestStep, grouped, guestsOf, handOffTotal, homeOf, isCutOff, isGuest, isQuiet, isRunOf, limitsOf, lineOf, memoryOf, merge, modelName, movedLine, runError, sizeOf, timeOf, tokens, usageOf, whenOf, whoOf } from './logic'
import { agentOf, type Call, processesOf, straysOf, treeOf } from './scan'

const agent = (id: string, more: Partial<Agent> = {}): Agent => ({
  id, toolUseIds: [`t-${id}`], brand: 'claude', name: id, model: 'claude-sonnet-5-6', isBackground: true,
  status: 'running', step: 'Running a command', tokens: 0, start: 0, seen: 0, ...more,
})

test('an ended child stays under its running parent; ended parents are finished', async () => {
  const list = [agent('old', { status: 'done', end: 5 }), agent('parent', { start: 1 }),
    agent('child', { parentId: 'parent', status: 'done', end: 9, start: 2 })]
  const { running, finished } = grouped(list)
  expect(running.map(r => `${r.agent.id}:${r.depth}`).join()).toBe('parent:0,child:1')
  expect(finished.map(r => r.agent.id).join()).toBe('old')
})

test('quiet starts at two minutes, and never while waiting on a child', async () => {
  const parent = agent('parent', { step: 'Starting a helper' })
  expect(isQuiet([parent], parent, 119_999)).toBe(false)
  expect(timeOf([parent], parent, 148_000)).toBe('Quiet 2m')
  const list = [parent, agent('child', { parentId: 'parent', seen: 148_000 })]
  expect(isQuiet(list, parent, 148_000)).toBe(false)
  expect(lineOf(list, parent)).toBe('Waiting on child')
  // Busy beside a background child, or ended: its own words stay.
  expect(lineOf(list, { ...parent, step: 'Reading a file' })).toBe('Reading a file')
  expect(lineOf(list, { ...parent, status: 'done', step: 'Report' })).toBe('Report')
})

test('a child goes down with a stopped parent, but not one that ends later or under a finished parent', () => {
  const list = (more: Partial<Agent>) => [agent('p', more), agent('c', { parentId: 'p' }), agent('g', { parentId: 'c' })]
  const cut = (more: Partial<Agent>) => ['c', 'g', 'p'].map(id => isCutOff(list(more), list(more).find(a => a.id === id)!, 10_000)).join()
  expect(cut({ isStopping: true })).toBe('true,true,false')
  expect(cut({ status: 'stopped', end: 9000 })).toBe('true,true,false')
  expect(cut({ status: 'stopped', end: 4000 })).toBe('false,false,false')
  expect(cut({ status: 'done', end: 9000 })).toBe('false,false,false')
})

test('words', async () => {
  expect([duration(124_000), tokens(3439), tokens(9956), modelName('claude-haiku-5-5')].join()).toBe('2m 4s,3.4k,10k,Haiku')
})

test('ask.py commands name their guests and folder', async () => {
  const two = guestsOf('S=/x\npython3 "$S/ask.py" codex --brief "$S/My Plan.md" --run-dir "/tmp/my run" &\npython3 "$S/ask.py" gemini --brief b.md --run-dir $S/r &')
  expect(two.map(g => `${g.brand}|${g.brief}|${g.runDir}`).join()).toBe('codex|my-plan|/tmp/my run,antigravity|b|undefined')
  expect(guestsOf('echo "ask.py codex --run-dir /tmp/elsewhere"').length).toBe(0)
  expect(guestsOf('cat ask.py').length).toBe(0)
  expect(guestsOf('python3 ask.py codex \\\n  --cwd /p \\\n  --brief "/t/My Plan.md"').map(g => g.brief).join()).toBe('my-plan')
})

const info = (status: AgentInfo['status'], more: Partial<AgentInfo> = {}) => ({ id: 'a', status, ...more }) as AgentInfo

test('a guest log tells its step, past a cut first line', () => {
  const tool = '{"event":"step_update","step_update":{"step_type":"tool","state":"ACTIVE","tool_name":"search_web"}}'
  expect(guestStep(`ut off"}\n${tool}\n`)).toBe('Searching the web')
  expect(guestStep(`${tool}\n{"step_update":{"step_type":"agent_response"}}`)).toBe('Writing its answer')
  expect(guestStep('{"type":"item.started","item":{"type":"command_execution"}}')).toBe('Running a command')
  expect(guestStep('')).toBe(undefined)
})

test('a Pi log tells its step from its own lines', () => {
  const at = (line: object) => guestStep(JSON.stringify(line))
  expect(at({ type: 'tool_execution_start', toolCallId: '1', toolName: 'bash', args: { command: 'ls' } })).toBe('Running a command')
  expect(at({ type: 'tool_execution_update', toolName: 'grep' })).toBe('Reading files')
  expect(at({ type: 'tool_execution_end', toolName: 'read' })).toBe('Reading files')
  for (const toolName of ['find', 'ls']) expect(at({ type: 'tool_execution_start', toolName })).toBe('Reading files')
  for (const kind of ['text_start', 'text_delta', 'text_end'])
    expect(at({ type: 'message_update', usage: {}, assistantMessageEvent: { type: kind } })).toBe('Writing its answer')
  for (const kind of ['thinking_start', 'thinking_delta', 'thinking_end', 'toolcall_start', 'toolcall_delta', 'toolcall_end'])
    expect(at({ type: 'message_update', assistantMessageEvent: { type: kind } })).toBe('Thinking')
  // Lines that say nothing of the step are skipped, down to the last that does.
  const steps = [
    { type: 'session', id: 's' },
    { type: 'tool_execution_start', toolName: 'read' },
    { type: 'message_end', message: { role: 'assistant', content: [] } },
    { type: 'turn_end' },
    { type: 'agent_end' },
    { type: 'agent_settled' },
  ]
  expect(guestStep(steps.map(l => JSON.stringify(l)).join('\n'))).toBe('Reading files')
  expect(guestStep(JSON.stringify({ type: 'agent_settled' }))).toBe(undefined)
})

test('the engine decides when an agent ends, and may take it back', async () => {
  const a = agent('a', { start: 1000, seen: 1000 })
  // A parent whose turn ended while it waits on a child is not done.
  expect(merge(a, info('waiting'), 9000).status).toBe('waiting')
  const done = merge(a, info('completed'), 9000)
  expect(`${done.status} ${done.end}`).toBe('done 9000')
  // Polled again: the same row, so no second alert and no new end time.
  expect(merge(done, info('completed'), 12_000)).toBe(done)
  const again = merge(done, info('running'), 20_000)
  expect(`${again.status} ${again.start} ${again.end}`).toBe('running 20000 undefined')
  expect(merge(a, info('killed'), 9000).status).toBe('stopped')
  expect(merge(a, undefined, 2000)).toBe(a)
  expect(merge(a, undefined, 9000).status).toBe('done')
})

test('the model that answered wins over the one asked for', async () => {
  const lastRequest = { at: 5, model: 'claude-opus-5-6' } as AgentInfo['lastRequest']
  expect(modelName(merge(agent('a'), info('running', { lastRequest }), 10).model)).toBe('Opus')
})

test('an Opus advisor does not make a Sonnet agent look like Opus', async () => {
  const usage = [{ model: 'claude-sonnet-5-6', output_tokens: 40 }, { model: 'claude-opus-5-6', output_tokens: 2 }] as unknown as AgentInfo['usage']
  const lastRequest = { at: 5, model: 'claude-sonnet-5-6' } as AgentInfo['lastRequest']
  const next = merge(agent('a'), info('running', { usage, lastRequest }), 10)
  expect(`${modelName(next.model)} ${next.tokens}`).toBe('Sonnet 42')
  expect(modelName(merge(agent('a'), info('running', { usage, model: 'claude-sonnet-5-6' }), 10).model)).toBe('Sonnet')
})

test('a Codex run shows its model, and a relay never shows Claude\'s as Codex\'s', () => {
  const run = agent('c', { brand: 'codex', rounds: 0, model: 'gpt-6.2-sol' })
  expect(whoOf(run)).toBe('Codex gpt-6.2-sol')
  expect(whoOf({ ...run, model: '' })).toBe('Codex')
  expect(whoOf(agent('r', { brand: 'codex', model: 'claude-haiku-5-5' }))).toBe('Codex')
})

const paneProps = {
  title: 'agentstrip', isFocused: false, bodyColumns: 46, placement: 'dock',
  scroll: { offset: 0, bodyRows: 40 }, view: {},
} as const

test('a Claude agent counts what it read once and what it wrote, and never goes down', () => {
  const info = (...usage: object[]) => ({ id: 'a', status: 'running', usage }) as unknown as AgentInfo
  const step = { model: 'claude-haiku-5-5', input_tokens: 200, cache_creation_input_tokens: 62_000, cache_read_input_tokens: 500_000, output_tokens: 251 }
  const one = merge(agent('a'), info(step), 1)
  expect(flow(one.tokens, one.input)).toBe('62k in · 251 out')
  const less = merge(one, info({ ...step, input_tokens: 5, cache_creation_input_tokens: 0, output_tokens: 3 }), 2)
  expect(flow(less.tokens, less.input)).toBe('62k in · 251 out')
  expect(flow(251)).toBe('251 out')
  expect(flow(0)).toBe('')
})

test('an agent is drawn in the pane and on its chat row, on its real model', async ($, on) => {
  let now = 1_000_000
  on('clock.now', () => ({ value: now }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-6', agentId: 'a1' }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  on('turn.complete', (_, e) => ({ text: e.answer }) as never)

  await $.agent.spawn({
    tool_use_id: 't1', prompt: 'secret words', description: 'Docs check', subagentType: 'general-purpose', model: 'haiku',
    provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude-opus-5-6', background: false, fork: false,
  })
  now += 124_000

  const glance = await $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: { ...paneProps, placement: 'widget', anchoredEdges: [] }, surface: 'desktop' })
  expect((await glance.find({ type: 'Text', text: /Docs check/ }))?.text).toBe('Docs check')
  expect((await glance.find({ type: 'Button' })) === undefined).toBe(true)
  await glance.unmount()

  const pane = await $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: paneProps, surface: 'desktop' })
  expect((await pane.find({ type: 'Text', text: /Docs check/ }))?.text).toBe('Docs check')
  expect((await pane.find({ type: 'Text', text: /Sonnet/ }))?.text).toBe('Sonnet · Starting')
  await pane.press({ key: 'open-a1' })
  expect((await pane.find({ type: 'Text', text: /asked for/ }))?.text).toBe('You asked for Haiku; it ran on Sonnet.')
  await pane.unmount()

  await $.turn.complete({ turnId: 'x', agentId: 'a1', answer: '**All 24 claims hold.**', durationMs: 1, isAborted: false, reason: 'answer' })
  const chat = (id: string) => $.ui.mount({
    plugin: 'agentstrip', component: 'ToolUse', requestId: id, surface: 'desktop',
    props: { tool_use_id: id, tool: 'Agent', input: {}, isRunning: false, isErrored: false, isInterrupted: false },
  })
  const row = await chat('t1')
  expect((await row.find({ type: 'Text', text: /claims/ }))?.text).toBe('Sonnet · All 24 claims hold.')
  await row.unmount()
  const other = await chat('t2')
  expect((await other.find({ type: 'Text', text: /engine/ })) !== undefined).toBe(true)
  await other.unmount()
})

test('a reset names the day only when it is not today', () => {
  const now = new Date(2026, 11, 23, 9, 0).getTime()
  expect(/^Resets at 4:20\sPM$/.test(whenOf('Resets', new Date(2026, 11, 23, 16, 20).toISOString(), now))).toBe(true)
  expect(/^Resets Sat 4:20\sPM$/.test(whenOf('Resets', new Date(2026, 11, 26, 16, 20).toISOString(), now))).toBe(true)
})

test('with no agents the pane says so, on every surface', async $ => {
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const pane = await $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: paneProps, surface })
    expect((await pane.find({ type: 'Text', text: /No agents yet/ })) !== undefined).toBe(true)
    await pane.unmount()
  }
})

test('Stop asks Claude Code to stop that agent', async ($, on) => {
  const asked: unknown[] = []
  on('clock.now', () => ({ value: 1 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'b1' }))
  on('agent.call', (_, e) => {
    asked.push(e)
    return { value: { result: {}, text: 'ok' } } as never
  })
  await $.agent.spawn({
    tool_use_id: 't9', prompt: 'x', description: 'Stop me', subagentType: 'general-purpose', model: 'haiku',
    provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude-opus-5-6', background: true, fork: false,
  })
  const pane = await $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: paneProps, surface: 'desktop' })
  // Pressed twice: the second press asks for nothing.
  await Promise.all([pane.press({ key: 'stop-b1' }), pane.press({ key: 'stop-b1' })])
  expect(JSON.stringify(asked)).toBe('[{"tool":"TaskStop","input":{"task_id":"b1"}}]')
  expect((await pane.find({ type: 'Text', text: /^Stopping$/ })) !== undefined).toBe(true)
  await pane.unmount()
})

test('Stop tells Claude it was the person, before the stop', async ($, on) => {
  const seen: string[] = []
  on('clock.now', () => ({ value: 1 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'b1' }))
  on('session.append', (_, e, next) => {
    seen.push(`${e.message.type}: ${JSON.stringify(e.message.content)}`)
    return next(e)
  })
  on('agent.call', () => {
    seen.push('stop')
    return { value: { result: {}, text: 'ok' } } as never
  })
  await $.agent.spawn({
    tool_use_id: 't9', prompt: 'x', description: 'Stop me', subagentType: 'general-purpose', model: 'haiku',
    provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude-opus-5-6', background: true, fork: false,
  })
  const pane = await $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: paneProps, surface: 'desktop' })
  await pane.press({ key: 'stop-b1' })
  await pane.unmount()
  expect(seen.length).toBe(2)
  expect(/^user: .*pressed Stop on .*Stop me/.test(seen[0] ?? '')).toBe(true)
  expect(seen[1]).toBe('stop')
})

test('/strip free unloads the local model, and says why when it cannot', async ($, on) => {
  mock.clock(on, { now: 5000 })
  const asked: string[] = []
  let ran = { exitCode: 0, stdout: 'some-model is out of memory\n', stderr: '' }
  on('process.run', (_, e) => { asked.push(e.argv.slice(1).join(' ').replace(/^.*scripts/, 'scripts')); return { value: ran } as never })
  const run = async () => (await $.command.run({ command: 'strip', args: 'free' } as never)).text
  const first = await run()
  if (first === 'Local models need macOS for now.') return // The tests run on Windows too.
  expect(first).toBe('some-model is out of memory.')
  expect(asked.join()).toBe('scripts/free.py')
  ran = { exitCode: 5, stdout: '', stderr: 'free.py: some-model is at work for something else. Try again when it is done\n' }
  expect(await run()).toBe('The local model was not unloaded: some-model is at work for something else. Try again when it is done.')
})

test('the local model can be unloaded only while no local run is going', () => {
  const run = (status: Agent['status'], start: number) => agent('l', { brand: 'local', status, start })
  expect([memoryOf([run('running', 1)], 0, 9), memoryOf([run('done', 1)], 0, 9), memoryOf([run('done', 1)], -1, 9), memoryOf([run('done', 1)], 9, 99), memoryOf([run('done', 1)], 9, 70_000)].join())
    .toBe(',Unload model,Unloading,Out of memory,Unload model')
})

test('/strip mute is remembered and leaves the pane alone', async ($, on) => {
  const kept = new Map<string, unknown>()
  let opened = 0
  on('store.get', (_, e) => ({ value: kept.get(e.key) }) as never)
  on('store.set', (_, e) => { kept.set(e.key, e.value); return { value: undefined } as never })
  on('ui.open', () => { opened++; return { value: { isPlaced: true } } })
  const run = async () => (await $.command.run({ command: 'strip', args: 'mute' } as never)).text
  expect(/are off/.test((await run()) ?? '')).toBe(true)
  expect(kept.get('isMuted')).toBe(true)
  expect(/are on/.test((await run()) ?? '')).toBe(true)
  expect(`${kept.get('isMuted')} ${opened}`).toBe('false 0')
})

const hand = (id: string, more: Partial<HandOff> = {}): HandOff => ({
  id, session: 's', label: id, before: 5000, after: 1000, usd: 0.004, startedAt: 0, phase: 'done', state: 'Claude got the notes', notes: 'n', detail: null, full: null, ...more,
})

test('hand-off sizes add up over the finished ones only', () => {
  expect(sizeOf(hand('a', { after: null }))).toBe('5.0k tokens')
  expect(handOffTotal([hand('a'), hand('b', { phase: 'working', after: null })])).toBe('5.0k to 1.0k tokens · under $0.01')
  expect(handOffTotal([])).toBe('')
})

test('the Hand-offs tab shows this chat only, and is absent without input-router', async ($, on) => {
  let cards: HandOff[] = []
  on('clock.now', () => ({ value: 1 }))
  on('session.id', () => ({ value: 's' }))
  on('state.get', { plugin: 'input-router' }, () => ({ value: { value: cards, version: 1 } }) as never)
  const mount = () => $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: paneProps, surface: 'desktop' })
  const bare = await mount()
  expect((await bare.find({ type: 'Text', text: /^Hand-offs$/ })) === undefined).toBe(true)
  await bare.unmount()
  cards = [hand('notes.md'), hand('other.md', { session: 'elsewhere' })]
  const pane = await mount()
  await pane.press({ key: 'tab-handoffs' })
  expect((await pane.find({ type: 'Text', text: /notes\.md/ })) !== undefined).toBe(true)
  expect((await pane.find({ type: 'Text', text: /other\.md/ })) === undefined).toBe(true)
  await pane.unmount()
})

test('a guest finds its run by the folder name, and tells why it failed', () => {
  const g = agent('g', { brand: 'antigravity', brief: 'plan', start: new Date(2026, 11, 23, 11, 3, 24, 700).getTime() })
  expect(isRunOf('110324-gemini-plan-5079', g)).toBe(true)
  expect(isRunOf('104144-gemini-plan-7723', g)).toBe(false)
  expect(isRunOf('110324-codex-plan-5079', g)).toBe(false)
  expect(isRunOf('110324-gemini-plan2-5079', g)).toBe(false)
  expect(runError('agy ended with status ERROR: Individual quota reached. Please upgrade. | stderr: x')).toBe('Individual quota reached')
  expect(runError(null)).toBe('Ended with an error')
})

test('a local run is known by its launcher, and goes by its model', () => {
  const found = guestsOf('python3 "/x/scripts/ask.py" pi --brief "/tmp/Find: Dead Code.md" --cwd "/p/codex --brief" --run-dir "/tmp/my run"')
  expect(found.map(g => `${g.brand}|${g.brief}|${g.runDir}`).join()).toBe('local|find-dead-code|/tmp/my run')
  // The seat is only the argument itself: not a folder, a brief or a longer word.
  expect(guestsOf('python3 "/x/pi/ask.py" codex --brief "/tmp/pi.md"').map(g => g.brand).join()).toBe('codex')
  expect(guestsOf('python3 scripts/ask.py pip --brief b.md').length + guestsOf('python3 scripts/ask.py python --brief b.md').length).toBe(0)
  expect(guestsOf('cat scripts/ask.py pi --brief x').length).toBe(0)
  // The launcher's path may sit in a variable.
  expect(guestsOf('A=/x/ask.py; python3 "$A" pi --brief b.md').map(g => g.brand).join()).toBe('local')
  const a = agent('l', { brand: 'local', brief: 'find-dead-code', rounds: 0, model: '', start: new Date(2026, 11, 23, 11, 3, 24, 700).getTime() })
  expect(isRunOf('110325-pi-find-dead-code-5079', a)).toBe(true)
  expect(isRunOf('110325-local-find-dead-code-5079', a)).toBe(false)
  expect(isRunOf('110325-gemini-find-dead-code-5079', a)).toBe(false)
  expect(isRunOf('110325-codex-find-dead-code-5079', a)).toBe(false)
  expect(whoOf(a)).toBe('Local')
  expect(whoOf({ ...a, model: 'some-model' })).toBe('some-model')
  expect(askedLine({ ...a, model: 'some-model' })).toBe('Claude asked it on your local model server. Model: some-model.')
  expect(askedLine({ ...a, brand: 'codex' })).toBe('Claude asked it.')
  expect(usageOf([{ ...a, tokens: 200, input: 5000 }, agent('c', { brand: 'codex', rounds: 0, tokens: 7 })]).map(u => `${u.name}: ${u.facts}`).join('; '))
    .toBe('Codex: 1 agent · 7 out; Local: 1 agent · 5.0k in · 200 out')
})

test('Windows paths and command lines are read like the Mac ones', () => {
  expect(homeOf('C:\\Users\\Sam J\\.claude\\mods\\agentstrip')).toBe('C:/Users/Sam J')
  expect(homeOf('/Users/user/mods/agentstrip')).toBe('/Users/user')
  const at = (dir: string) => guestsOf(`python "C:/x/ask.py" codex --brief "D:\\a\\My Plan.md" --run-dir "${dir}"`)[0]
  expect(`${at('/d/council runs/a')?.runDir}|${at('D:\\council runs\\a')?.runDir}|${at('runs/a')?.runDir}`).toBe('D:/council runs/a|D:/council runs/a|undefined'.replace('D', 'd'))
  expect(at('/d/x')?.brief).toBe('my-plan')
  // The person's own Codex, on a number a guest once had.
  expect(isGuest('"C:\\Program Files\\codex\\codex.exe" exec --json', 'D:/r')).toBe(false)
  expect(isGuest('node.exe codex.js exec -o "C:\\Users\\Sam J\\r\\one\\r1-answer.md" -', 'c:/Users/Sam J/r/one')).toBe(true)
  expect(isGuest('node.exe D:\\r\\one\\job.js', 'D:/r/one')).toBe(true)
  expect(isGuest('C:\\Windows\\explorer.exe', 'D:/r')).toBe(false)
  // Another run, whose folder only begins the same.
  expect(isGuest('node.exe D:\\r\\one0\\job.js', 'D:/r/one')).toBe(false)
  // The Pi guest is a bare program name, and only that.
  expect(isGuest('pi', '/r')).toBe(true)
  expect(isGuest('  pi  ', '/r')).toBe(true)
  expect(isGuest('pip', '/r')).toBe(false)
  expect(isGuest('/x/pi-something', '/r')).toBe(false)
})

test('usage adds up per brand, and a relay\'s tokens are never Codex\'s', () => {
  const guest = (id: string, more: Partial<Agent>) => agent(id, { rounds: 0, brand: 'codex', ...more })
  const told = (list: Agent[]) => usageOf(list).map(u => `${u.name}: ${u.facts}${u.relay && ` | ${u.relay}`}`).join('; ')
  expect(told([])).toBe('')
  expect(told([guest('x', { tokens: 1200 }), agent('a', { tokens: 3000, input: 20_000, cost: 0.5 }), agent('b', { tokens: 439, cost: 0.05 })]))
    .toBe('Claude: 2 agents · 20k in · 3.4k out · about $0.55; Codex: 1 agent · 1.2k out')
  const relay = agent('r', { brand: 'codex', tokens: 900, input: 60_000, cost: 0.004 })
  expect(told([relay])).toBe('Codex: 1 agent | 60k in · 900 out · under $0.01')
  // What the relay's Codex used, and a run with no count yet, are unknown: the sum says so.
  expect(told([relay, guest('x', { tokens: 1200 })])).toBe('Codex: 2 agents · at least 1.2k out | 60k in · 900 out · under $0.01')
  expect(told([guest('g', { brand: 'antigravity', tokens: 0 })])).toBe('Gemini: 1 agent')
})

const START = { cwd: '/', surface: 'desktop', isInteractive: true } as const
const RESET = Date.UTC(2026, 11, 23, 23) / 1000
const window = (minutes: number, percent: number, resets = RESET) => ({ used_percent: percent, window_minutes: minutes, resets_at: resets })
const report = (at: string, limits: unknown) =>
  JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: limits } })

test('Codex limits: the newest line wins, named by length, past odd lines', () => {
  const told = (log: string) => limitsOf(log)?.meters.map(m => `${m.name} ${m.percent}`).join()
  const good = report('2026-12-23T19:00:00.000Z', { limit_id: 'codex', primary: window(10080, 40.4), secondary: window(300, 3) })
  expect(told(`ut off"}\n${report('2026-12-23T18:00:00.000Z', { primary: window(300, 99) })}\n${good}\n`)).toBe('Weekly limit 40,5-hour limit 3')
  // A half-written line, one without limits, another product's limits and a chat that quotes one are passed over.
  expect(told([good, report('2026-12-23T19:01:00.000Z', null), report('2026-12-23T19:01:00.000Z', { limit_id: 'other', primary: window(300, 88) }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', text: '"token_count"' } }), good.slice(0, 90)].join('\n'))).toBe('Weekly limit 40,5-hour limit 3')
  // A changed format shows nothing.
  expect(told(report('2026-12-23T19:00:00.000Z', { primary: { used: 4 }, secondary: window(60, 5) }))).toBe('')
  expect(told(report('never', { primary: window(300, 5) }))).toBe(undefined)
  expect(told('')).toBe(undefined)
})

const spawn = ($: Engine, more: { description?: string; subagentType?: string } = {}) => $.agent.spawn({
  tool_use_id: 't', prompt: 'x', description: 'Job', subagentType: 'general-purpose', model: 'haiku',
  provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude-opus-5-6', background: false, fork: false, ...more,
})
/** The pane's Usage group as text, or nothing. */
const usageText = async ($: Engine) => {
  const pane = await $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: paneProps, surface: 'desktop' })
  const words = (await pane.findAll({ type: 'Text' })).map(t => t.text)
  await pane.unmount()
  return words.includes('Usage') ? words.slice(words.indexOf('Usage') + 1).join(' | ') : ''
}

test('Codex logs are read only for a Codex agent, and the newest report is shown without its expired window', async ($, on) => {
  const start = new Date(2026, 11, 23, 12).getTime()
  const at = (before: number) => new Date(start - before).toISOString()
  const logs: Record<string, { mtimeMs: number; text: string }> = {
    // Written to last, yet its last report is the older one.
    'rollout-a.jsonl': { mtimeMs: start - 1000, text: report(at(9e6), { primary: window(300, 77, start / 1000 + 900), secondary: window(10080, 66, start / 1000 + 9000) }) },
    'rollout-b.jsonl': { mtimeMs: start - 2000, text: report(at(3000), { primary: window(300, 55, start / 1000 - 1), secondary: window(10080, 41, start / 1000 + 9000) }) },
    'rollout-c.jsonl': { mtimeMs: start - 9000, text: 'never opened' },
  }
  const listed: string[] = []
  const opened: string[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const clock = mock.clock(on, { now: start })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: undefined }) as never)
  on('agent.list', () => ({ value: [] }))
  let id = 0
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: `m${id++}` }))
  on('fs.list', (_, e) => {
    listed.push(e.path)
    return { value: e.path.replace(/\\/g, '/').endsWith('/.codex/sessions/2026/12/23')
      ? Object.entries(logs).map(([name, l]) => ({ name, kind: 'file' as const, size: 100_000, mtimeMs: l.mtimeMs, isLink: false })) : [] }
  })
  on('fs.read', (_, e) => {
    const name = e.path.split(/[\\/]/).at(-1)!
    opened.push(`${name} ${e.offset} ${e.length}`)
    return { value: logs[name]!.text }
  })
  await $.session.start(START)
  expect(await usageText($)).toBe('')
  await spawn($)
  await clock.advance(31_000)
  expect(listed.length).toBe(0)
  expect(await usageText($)).toBe('Claude | 1 agent')
  await spawn($, { subagentType: 'gpt-astra' })
  await clock.advance(16_000)
  expect(opened.slice(0, 2).join()).toBe('rollout-a.jsonl 34464 65536,rollout-b.jsonl 34464 65536')
  expect(opened.some(o => o.startsWith('rollout-c'))).toBe(false)
  const text = await usageText($)
  expect(/^Claude \| 1 agent \| Codex \| 1 agent \| Weekly limit \| Resets at 2:30\sPM \| 41% \| Limits last reported at 11:59\sAM$/.test(text)).toBe(true)
})

test('usage keeps counting agents trimmed off the list, and one that comes back only once', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const clock = mock.clock(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: undefined }) as never)
  const ids = new Set<string>()
  on('agent.list', () => ({ value: [...ids].map(id => ({ id, status: 'completed', usage: [{ model: 'claude-haiku-5-5', input_tokens: 90, output_tokens: 10 }] })) }) as never)
  let next = ''
  on('agent.spawn', () => { ids.add(next); return { model: 'claude-haiku-5-5', agentId: next } })
  await $.session.start(START)
  for (let i = 0; i < 104; i++) { next = `n${i}`; await spawn($) }
  await clock.advance(2000)
  next = 'late'
  await spawn($)
  await clock.advance(2000)
  expect(await usageText($)).toBe('Claude | 105 agents · 9.4k in · 1.1k out')
  // n0 was trimmed; more work for it brings it back.
  next = 'n0'
  await spawn($)
  await clock.advance(2000)
  expect(await usageText($)).toBe('Claude | 105 agents · 9.4k in · 1.1k out')
})

test('a run brings its own tokens; a follow-up round does not', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const clock = mock.clock(on, { now: 1_000_000 })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: undefined }) as never)
  on('agent.list', () => ({ value: [] }))
  on('fs.list', () => ({ value: [] }))
  on('ui.notify', () => ({ value: { isSent: true, channel: 'x' } }) as never)
  const round = { ok: true, model: 'gpt', usage: { input_tokens: 12800, cached_input_tokens: 2800, output_tokens: 512 } }
  let rounds: unknown[] = []
  on('fs.read', (_, e) => ({ value: e.path.endsWith('meta.json') ? JSON.stringify({ rounds }) : '' }))
  on('tool.run', () => ({ result: {}, text: '' }) as never)
  await $.session.start(START)
  const ask = (id: string) => $.tool.run({ tool: 'Bash', tool_use_id: id, command: 'python3 /x/ask.py codex --brief b.md --run-dir /tmp/r', input: { command: 'python3 /x/ask.py codex --brief b.md --run-dir /tmp/r' } } as never)
  await ask('q1')
  rounds = [round]
  await clock.advance(3000)
  expect(await usageText($)).toBe('Codex | 1 agent · 10k in · 512 out')
  await ask('q2')
  rounds = [round, round]
  await clock.advance(3000)
  expect(await usageText($)).toBe('Codex | 2 agents · at least 10k in · 512 out')
})

test('a local run is found in its own folder, shows its model and step, and brings its tokens', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const now = new Date(2026, 11, 23, 11, 3, 24).getTime()
  const clock = mock.clock(on, { now })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: undefined }) as never)
  on('agent.list', () => ({ value: [] }))
  on('ui.notify', () => ({ value: { isSent: true, channel: 'x' } }) as never)
  const listed: string[] = []
  on('fs.list', (_, e) => {
    listed.push(e.path)
    return { value: e.path.replace(/\\/g, '/').endsWith('/.agentstrip/runs/20261223') ? [{ name: '110324-pi-b-12ab', kind: 'dir', size: 0, mtimeMs: now }] : [] } as never
  })
  let rounds: unknown[] = []
  on('fs.stat', () => ({ value: { kind: 'file', size: 99, mtimeMs: now } }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: '4242 codex exec', stderr: '' } }) as never)
  on('fs.read', (_, e) => ({
    value: e.path.endsWith('meta.json') ? JSON.stringify({ model: 'some-model', rounds })
      : e.path.endsWith('.jsonl') ? '{"type":"tool_execution_start","toolCallId":"1","toolName":"bash","args":{"command":"ls"}}'
      : e.path.endsWith('.lock') ? '4242' : e.path.endsWith('answer.md') ? 'All good' : '',
  }))
  on('tool.run', () => ({ result: {}, text: '' }) as never)
  await $.session.start(START)
  const command = 'python3 "/x/scripts/ask.py" pi --brief /tmp/b.md --cwd /p'
  await $.tool.run({ tool: 'Bash', tool_use_id: 'l1', command, input: { command } } as never)
  const text = async () => {
    const pane = await $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: paneProps, surface: 'desktop' })
    const all = (await pane.findAll({ type: 'Text' })).map(t => t.text).join(' | ')
    await pane.unmount()
    return all
  }
  await clock.advance(3000)
  expect((await text()).includes('some-model · Running a command')).toBe(true)
  rounds = [{ ok: true, model: 'some-model', usage: { input_tokens: 21000, cached_input_tokens: 15000, output_tokens: 198 } }]
  await clock.advance(3000)
  expect(await usageText($)).toBe('Local | 1 agent · 6.0k in · 198 out | Unload model')
})

test('a helper agent keeps one row over its rounds: tokens add up, and a Stop from the app is no failure', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const now = new Date(2026, 11, 23, 11, 3, 24).getTime()
  const clock = mock.clock(on, { now })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: undefined }) as never)
  on('agent.list', () => ({ value: [] }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'abcdefgh123' }))
  on('ui.notify', () => ({ value: { isSent: true, channel: 'x' } }) as never)
  on('fs.list', (_, e) => ({ value: e.path.replace(/\\/g, '/').endsWith('/runs/20261223') ? [{ name: '110324-pi-abcdefgh-word-12ab', kind: 'dir', size: 0, mtimeMs: now }] : [] }) as never)
  const rounds: unknown[] = []
  on('fs.stat', () => ({ value: { kind: 'file', size: 99, mtimeMs: now } }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: '4242 pi', stderr: '' } }) as never)
  on('fs.read', (_, e) => ({ value: e.path.endsWith('meta.json') ? JSON.stringify({ model: 'qwen4', rounds }) : e.path.endsWith('.lock') ? '4242' : e.path.endsWith('answer.md') ? 'PLUM' : '' }))
  await $.session.start(START)
  const ask = (more = {}) => $.agent.spawn({ tool_use_id: 't1', prompt: 'Go', description: 'Word', subagentType: 'agentstrip:pi', background: true, ...more } as never)
  const usage = { input_tokens: 2000, cached_input_tokens: 0, output_tokens: 10 }
  await ask()
  rounds.push({ ok: true, model: 'qwen4', usage })
  await clock.advance(3000)
  await ask({ resume: { agentId: 'abcdefgh123' } })
  rounds.push({ ok: true, model: 'qwen4', usage })
  await clock.advance(3000)
  expect(await usageText($)).toBe('Local | 1 agent · 4.0k in · 20 out | Unload model')
  await ask({ resume: { agentId: 'abcdefgh123' } })
  rounds.push({ ok: false, model: 'qwen4', error: 'It was stopped' })
  await clock.advance(3000)
  const pane = await $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: paneProps, surface: 'desktop' })
  const all = (await pane.findAll({ type: 'Text' })).map(t => t.text).join(' | ')
  await pane.unmount()
  expect(all).toMatch(/Stopped/)
  expect(all.includes('Failed')).toBe(false)
  // The chat keeps telling how that round ended, also once a follow-up went well.
  await ask({ tool_use_id: 't2', resume: { agentId: 'abcdefgh123' } })
  rounds.push({ ok: true, model: 'qwen4', usage })
  await clock.advance(3000)
  const task = { id: 'abcdefgh123', toolUseId: 't1', status: 'completed' }
  const line = await $.ui.mount({ plugin: 'agentstrip', component: 'UserMessage', requestId: 'm1', surface: 'terminal', props: { origin: { kind: 'task-notification' }, isExpanded: false, text: 'Agent "Word" finished', task } } as never)
  expect((await line.find({ type: 'Text' }))?.text).toBe('■ Agent "Word" was stopped')
  await line.unmount()
})

test('a run in PowerShell gets a row, and ends only when its process is known to be gone', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const clock = mock.clock(on, { now: 1_000_000 })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: undefined }) as never)
  on('agent.list', () => ({ value: [] }))
  on('fs.list', () => ({ value: [] }))
  on('ui.notify', () => ({ value: { isSent: true, channel: 'x' } }) as never)
  on('fs.read', (_, e) => ({ value: e.path.endsWith('meta.json') ? '{"rounds":[]}' : e.path.endsWith('round.lock') ? '4242' : '' }))
  on('tool.run', () => ({ result: {}, text: '' }) as never)
  let isUp = true
  on('process.run', (_, e) => {
    const isPs = e.argv[0] === '/bin/ps'
    const stdout = isPs ? (isUp ? '4242 codex exec' : '') : isUp ? '"codex.exe","4242","Console","1","9 K"' : 'INFO: No tasks are running which match the specified criteria.'
    return { value: { exitCode: 0, stdout, stderr: '' } } as never
  })
  await $.session.start(START)
  const command = 'python "/x/ask.py" codex --brief b.md --run-dir "/tmp/r"'
  await $.tool.run({ tool: 'PowerShell', tool_use_id: 'p1', command, input: { command } } as never)
  const stops = async () => {
    const pane = await $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: paneProps, surface: 'desktop' })
    const button = await pane.find({ type: 'Button', key: 'stop-p1-0' })
    await pane.unmount()
    return button !== undefined
  }
  await clock.advance(20_000)
  expect(await stops()).toBe(true)
  isUp = false
  await clock.advance(3000)
  expect(await stops()).toBe(false)
})

test('model-router\'s move is said in the agent\'s details, with what it saved', async ($, on) => {
  const move = { agentId: 'm1', from: 'claude-opus-5-6', to: 'claude-haiku-5-5', saved: null as number | null }
  expect(movedLine(move)).toBe('Model Router moved it from Opus to Haiku.')
  expect(movedLine({ ...move, saved: 0.12 })).toBe('Model Router moved it from Opus to Haiku, saving about $0.12.')
  expect(movedLine({ ...move, saved: -0.2 })).toBe('Model Router moved it from Opus to Haiku, costing about $0.20 more.')
  on('clock.now', () => ({ value: 1 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'm1' }))
  on('state.get', { plugin: 'model-router' }, () => ({ value: { value: [move], version: 1 } }) as never)
  await $.agent.spawn({
    tool_use_id: 't1', prompt: 'x', description: 'Moved', subagentType: 'general-purpose',
    provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude-opus-5-6', background: true, fork: false,
  })
  const pane = await $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: paneProps, surface: 'desktop' })
  await pane.press({ key: 'open-m1' })
  expect((await pane.find({ type: 'Text', text: /moved it from Opus to Haiku/ })) !== undefined).toBe(true)
  await pane.unmount()
})

test('an open hand-off gives its notes and points at the full text, and never runs it', async ($, on) => {
  const ran: string[] = []
  on('clock.now', () => ({ value: 1 }))
  on('session.id', () => ({ value: 's' }))
  on('state.get', { plugin: 'input-router' }, () => ({ value: { value: [hand('a.command', { detail: '/d/n.md', full: '/x/a.command' }), hand('bare')], version: 1 } }) as never)
  on('process.run', (_, e) => { ran.push(e.argv.join(' ')); return { value: { exitCode: 0, stdout: '', stderr: '' } } as never })
  const pane = await $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: paneProps, surface: 'desktop' })
  await pane.press({ key: 'tab-handoffs' })
  await pane.press({ key: 'hand-open-a.command' })
  // The links use the Mac's own opener, so Windows has none.
  if (/^file:\/\/\/[A-Za-z]:/.test((import.meta as { url?: string }).url ?? '')) expect((await pane.find({ type: 'Button', key: 'hand-notes-a.command' })) === undefined).toBe(true)
  else {
    await pane.press({ key: 'hand-notes-a.command' })
    await pane.press({ key: 'hand-full-a.command' })
    expect(ran.join('; ')).toBe('/usr/bin/open -t /d/n.md; /usr/bin/open -R /x/a.command')
  }
  await pane.press({ key: 'hand-open-bare' })
  expect((await pane.find({ type: 'Button', key: 'hand-notes-bare' })) === undefined).toBe(true)
  await pane.unmount()
})

const began = 1_000_000
const proc = (pid: string, parent: string, command: string, more: { group?: string; began?: number } = {}) => ({ pid, parent, group: more.group ?? pid, began: more.began ?? began, command })
const BASE = [proc('1', '0', '/sbin/launchd', { began: 0 }), proc('5', '1', '/A B/claude -p', { began: 0 }), proc('6', '1', '/A B/claude --x', { began: 0 }), proc('7', '1', '/T/Terminal', { began: 0 })]

test('only an agent at work counts, by its program and not by text that names it', () => {
  const yes = ['/opt/bin/codex exec -m gpt hi', 'codex -c a=b review', '/bin/sh /x y/codex exec', 'node /x/codex.js exec -', '"C:\\Program Files\\nodejs\\node.exe" "C:\\a b\\codex.js" exec -', 'C:\\x\\codex.exe exec', '/x/agy -p hi', '/x/claude --model opus --print hi', 'node /x/codex-companion.mjs task fix']
  expect(yes.map(c => agentOf(c)?.brand ?? `missed ${c}`).join()).toBe('codex,codex,codex,codex,codex,codex,antigravity,claude,codex')
  expect(agentOf('/x/codex exec -c model_provider="local" -m qwen')).toEqual({ brand: 'local', model: 'qwen' })
  const no = ['/bin/zsh -c eval codex exec hi', 'grep codex exec', 'vim /x/codex exec.md', '/x/codex app-server exec', '/x/codex login', '/x/claude plugin test .', '/x/A B/claude --args-from-env', '/usr/bin/tail /x/codex']
  expect(no.filter(c => agentOf(c)).join()).toBe('')
})

test('the process list reads the same from ps and from PowerShell', () => {
  const mac = processesOf('5\n    5     1     5 Wed Dec 23 17:15:06 2026     /x/claude\n')
  const windows = processesOf('5\r\n5 1 0 1798074906000 C:\\x\\claude.exe\r\n')
  expect([mac, windows].map(l => `${l?.root} ${l?.all[0]?.parent} ${l?.all[0]?.command}`).join()).toBe('5 1 /x/claude,5 1 C:\\x\\claude.exe')
  expect(mac?.all[0]?.began).toBe(new Date(2026, 11, 23, 17, 15, 6).getTime())
  expect(processesOf('')).toBe(undefined)
})

test('an agent is found however it was started, once, and only in its own session', () => {
  const call: Call = { id: 'c', command: 'bash "run it.sh"\nx', name: 'Mine', start: began, end: began + 100 }
  const find = (more: ReturnType<typeof proc>[], rows: Agent[] = [], calls = [call], seen = new Map<string, number>(), now = began + 9000) =>
    straysOf('5', [...BASE, ...more], calls, rows, seen, now).map(s => `${s.pid}:${s.call?.name}`).join()
  const shell = proc('10', '5', "/bin/zsh -c eval 'bash \"run it.sh\"\\012x'")
  expect(find([shell, proc('11', '10', 'bash run it.sh'), proc('12', '11', '/x/codex exec hi')])).toBe('12:Mine')
  // The wrapper and what it started are one agent.
  expect(find([shell, proc('12', '10', 'node /x/codex.js exec'), proc('13', '12', '/x/codex exec')])).toBe('12:Mine')
  // Cut loose: known by the call it began in, by its group, or by its lost parent.
  expect(find([proc('12', '1', '/x/codex exec', { group: '10' })])).toBe('12:Mine')
  expect(find([proc('12', '1', '/x/codex exec')], [], [call, { ...call, id: 'd', command: 'other' }])).toBe('12:undefined')
  const late = began + 600_000
  expect(find([proc('12', '1', '/x/codex exec', { group: '10', began: late })], [], [call], new Map([['10', late - 1000]]), late)).toBe('12:undefined')
  expect(find([proc('12', '10', '/x/codex exec', { group: '0', began: late })], [], [call], new Map([['10', late - 1000]]), late)).toBe('12:undefined')
  expect(find([proc('12', '1', '/x/codex exec', { began: late })], [], [call], new Map([['12', 1]]), late)).toBe('')
  // Another session's, and one in the person's own terminal.
  expect(find([proc('12', '6', '/x/codex exec'), proc('13', '7', '/bin/zsh'), proc('14', '13', '/x/codex exec')])).toBe('')
})

test('a run that has its own row gets no second one', () => {
  const at = (rows: Partial<Agent>[], command = '/x/codex exec -o /h/.agentstrip/runs/1/r1.md', call: Partial<Call> = {}) =>
    straysOf('5', [...BASE, proc('10', '5', '/bin/zsh -c x'), proc('12', '10', command)], [{ id: 'c', command: 'x', name: '', start: began, ...call }], rows.map(r => agent(r.id ?? 'row', { brand: 'codex', ...r })), new Map(), began + 2000).length
  expect(at([])).toBe(1)
  expect(at([{ rounds: 0, runDir: '/h/.agentstrip/runs/1' }])).toBe(0)
  expect(at([{ rounds: 0 }])).toBe(0) // Its folder is not known yet.
  expect(at([{ rounds: 0, runDir: '/h/.agentstrip/runs/2' }])).toBe(1)
  // A follow-up that names no seat, in the folder of a round that ended before it.
  expect(at([{ rounds: 0, runDir: '/h/.agentstrip/runs/1', status: 'done', end: began - 5000 }])).toBe(1)
  expect(at([{ id: 'relay' }], undefined, { agentId: 'relay' })).toBe(0)
  const routed = '/x/codex exec -c model_provider="openrouter" -o /h/.agentstrip/runs/1/r1.md'
  expect(at([], routed)).toBe(1)
  expect(at([{ brand: 'openrouter', rounds: 0, runDir: '/h/.agentstrip/runs/1' }], routed)).toBe(0)
  expect(at([{ brand: 'openrouter', rounds: 0 }], routed)).toBe(0)
  expect(at([{ id: 'helper', brand: 'claude' }], '/x/claude -p hi', { agentId: 'helper' })).toBe(1)
})

test('a found agent gets a row with no transcript, ends with its process, and Stop ends its whole tree', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const now = new Date(2026, 11, 23, 17, 15, 6).getTime()
  const clock = mock.clock(on, { now })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: undefined }) as never)
  on('agent.list', () => ({ value: [] }))
  on('fs.list', () => ({ value: [] }))
  on('ui.notify', () => ({ value: { isSent: true, channel: 'x' } }) as never)
  on('session.append', (_, e, next) => next(e))
  on('tool.run', () => ({ result: {}, text: '' }) as never)
  let isUp = true
  const killed: string[] = []
  on('process.run', (_, e) => {
    if (/kill/.test(e.argv[0]!)) killed.push(e.argv.join(' '))
    const line = (pid: number, parent: number, command: string) => (e.argv[0] === '/bin/sh' ? `${pid} ${parent} ${pid} Wed Dec 23 17:15:06 2026 ${command}` : `${pid} ${parent} 0 ${now} ${command}`)
    return { value: { exitCode: 0, stderr: '', stdout: ['5', line(5, 1, '/x/claude'), line(10, 5, '/bin/zsh -c bash go.sh'), ...(isUp ? [line(12, 10, '/x/codex exec -m gpt SECRET'), line(13, 12, 'rg x')] : [])].join('\n') } } as never
  })
  await $.session.start(START)
  await $.tool.run({ tool: 'Bash', tool_use_id: 't1', command: 'bash go.sh', description: 'Quiet review', input: { command: 'bash go.sh' } } as never)
  const pane = () => $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: paneProps, surface: 'desktop' })
  const text = async () => {
    const p = await pane()
    const all = (await p.findAll({ type: 'Text' })).map(t => t.text).join(' | ')
    await p.unmount()
    return all
  }
  await clock.advance(6000)
  expect(/Quiet review.*Working/.test(await text())).toBe(true)
  expect((await text()).includes('SECRET')).toBe(false)
  const p = await pane()
  await p.press({ key: `open-pid-12-${now}` })
  expect((await p.findAll({ type: 'Text' })).some(t => /transcript/.test(t.text))).toBe(false)
  await p.press({ key: `stop-pid-12-${now}` })
  await p.unmount()
  expect(/kill -TERM 13 12$|taskkill.exe \/PID 12 \/T \/F$/.test(killed.join())).toBe(true)
  isUp = false
  await clock.advance(6000)
  expect((await text()).includes('Stopped')).toBe(true)
})

test('a row draws its model\'s maker, else its brand', () => {
  const of = (model: string, brand: Agent['brand'] = 'openrouter') => logoOf({ brand, model })
  const is = (model: string, logo: string | undefined) => expect(`${model}: ${of(model) === logo}`).toBe(`${model}: true`)
  is('x-ai/grok-4', MAKER['x-ai'])
  is('deepseek/deepseek-r1-distill-qwen', MAKER.deepseek)
  is('~anthropic/claude-sonnet-latest', LOGO.claude)
  is('Qwen/Qwen3-Coder:free', MAKER.qwen)
  is('z-ai/glm-5@preset/fast', MAKER['z-ai'])
  is('openai/gpt-oss-120b', LOGO.codex)
  is('google/gemini-4-argon', MAKER['google-gemini'])
  is('~google/gemini-pro-latest', MAKER['google-gemini'])
  is('google/gemma-4-31b-it:free', MAKER['google-gemma'])
  is('google/lyria-4', MAKER.google)
  is('amazon/nova-2-lite-v1', MAKER['amazon-nova'])
  is('amazon/ergo-1.0', MAKER.amazon)
  is('meta-llama/llama-4', MAKER.meta)
  for (const id of ['', 'openrouter/auto', 'nobody/model', 'constructor/x', '__proto__/x', 'qwen', '@preset/mine']) is(id, LOGO.openrouter)
  expect(of('x-ai/grok-4', 'claude')).toBe(MAKER['x-ai'])
  expect(of('claude-sonnet-5-6', 'claude')).toBe(LOGO.claude)
  expect(of('nobody/model', 'claude')).toBe(LOGO.claude)
  for (const id of ['qwen4-35b-a3b', 'qwen/qwen3', 'lmstudio-community/Qwen4-35B']) expect(of(id, 'local')).toBe(MAKER.qwen)
  const local = {
    'llama3.3:70b': 'meta', 'Meta-Llama-3.1-8B': 'meta', 'hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M': 'meta', 'Llama-3.3-Nemotron-49B': 'nvidia',
    'google/gemma-3-12b': 'google-gemma', 'google_gemma-3-12b': 'google-gemma', '/models/mistral-small.gguf': 'mistralai', 'mistralai_Mistral-Small-3.2': 'mistralai',
    'deepseek-r1-distill-qwen': 'deepseek', phi4: 'microsoft', 'gpt-oss:20b': 'openai', 'zai-org/glm-5.3-flash': 'z-ai', 'kimi-k3': 'moonshotai', 'command-r7b': 'cohere', 'muse-glimmer-1.5': 'meta',
  }
  for (const [id, maker] of Object.entries(local)) expect(`${id}: ${of(id, 'local') === MAKER[maker]}`).toBe(`${id}: true`)
  for (const id of ['', 'some-model', 'dolphin-mistral', 'phind-codellama', 'mistrallite', 'llama3-gradient', 'reflection', 'constructor'])
    expect(`${id}: ${of(id, 'local') === LOGO.local}`).toBe(`${id}: true`)
  expect(of('x-ai/grok-4', 'codex')).toBe(LOGO.codex)
})

test('an openrouter.py command names its model, and a Codex pointed at OpenRouter is not Codex', () => {
  const found = guestsOf('python3 "/x/scripts/openrouter.py" --brief "/t/My Plan.md" --cwd /p --model "x-ai/grok-4:free"')
  expect(found.map(g => `${g.brand}|${g.brief}|${g.model}`).join()).toBe('openrouter|my-plan|x-ai/grok-4:free')
  expect(guestsOf('python3 openrouter.py --model=$M --brief b.md')[0]?.model).toBe('')
  // A model's name is not an ask.py seat.
  expect(guestsOf('python3 ask.py gemini --brief a.md; python3 openrouter.py --model openai/gpt-codex --brief b.md').map(g => g.brand).join()).toBe('antigravity,openrouter')
  expect(agentOf('/x/codex exec -c model_provider="openrouter" -m x-ai/grok-4')).toEqual({ brand: 'openrouter', model: 'x-ai/grok-4' })
  expect(agentOf('/x/codex exec -c model_provider=openrouter')?.brand).toBe('openrouter')
  const a = agent('o', { brand: 'openrouter', rounds: 0, model: '', brief: 'b', start: new Date(2026, 11, 23, 11, 3, 24).getTime() })
  expect(isRunOf('110325-openrouter-b-5079', a)).toBe(true)
  expect(`${whoOf(a)} ${whoOf({ ...a, model: 'x-ai/grok-4' })}`).toBe('OpenRouter x-ai/grok-4')
  expect(askedLine(a)).toBe('Claude asked it on OpenRouter.')
})

// The desktop's three places that draw a row, as the logo and words each gives it.
const logos = async ($: Engine, id: string, command: string) => {
  const props = { pane: paneProps, glance: { ...paneProps, placement: 'widget', anchoredEdges: [] } }
  const out: { source: unknown; alt: unknown }[] = []
  for (const p of [props.pane, props.glance]) {
    const pane = await $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: p as never, surface: 'desktop' })
    // The fold arrows are Svgs with no words.
    const svg = (await pane.findAll({ type: 'Svg' })).find(s => s.props.alt !== '')
    out.push({ source: svg?.props.source, alt: svg?.props.alt })
    await pane.unmount()
  }
  const row = await $.ui.mount({
    plugin: 'agentstrip', component: 'ToolUse', requestId: id, surface: 'desktop',
    props: { tool_use_id: id, tool: 'Bash', input: { command }, isRunning: false, isErrored: false, isInterrupted: false },
  })
  const svg = await row.find({ type: 'Svg' })
  out.push({ source: svg?.props.source, alt: svg?.props.alt })
  await row.unmount()
  return out
}

const guestWorld = (on: On, folders: string[], meta: (path: string) => unknown) => {
  const now = new Date(2026, 11, 23, 11, 3, 24).getTime()
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const clock = mock.clock(on, { now })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: undefined }) as never)
  on('agent.list', () => ({ value: [] }))
  on('ui.notify', () => ({ value: { isSent: true, channel: 'x' } }) as never)
  on('fs.list', (_, e) => ({
    value: e.path.replace(/\\/g, '/').endsWith('/.agentstrip/runs/20261223') ? folders.map(name => ({ name, kind: 'dir', size: 0, mtimeMs: now })) : [],
  }) as never)
  on('fs.stat', () => ({ value: { kind: 'file', size: 0, mtimeMs: now } }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: '4242 codex exec', stderr: '' } }) as never)
  on('fs.read', (_, e) => ({ value: e.path.endsWith('meta.json') ? JSON.stringify(meta(e.path)) : e.path.endsWith('.lock') ? '4242' : e.path.endsWith('answer.md') ? 'All good' : '' }))
  on('tool.run', () => ({ result: {}, text: '' }) as never)
  return clock
}

test('an OpenRouter run changes its icon once the model is known, and ends with its cost', async ($, on) => {
  let model = 'openrouter/auto'
  let rounds: unknown[] = []
  const clock = guestWorld(on, ['110324-openrouter-b-12ab'], () => ({ model, rounds }))
  await $.session.start(START)
  const command = 'python3 "/x/scripts/openrouter.py" --brief /tmp/b.md --cwd /p --model openrouter/auto'
  await $.tool.run({ tool: 'Bash', tool_use_id: 'o1', command, input: { command } } as never)
  const drawn = async (logo: string, alt: string) => {
    for (const got of await logos($, 'o1', command)) expect(`${got.alt} ${got.source === logo}`).toBe(`${alt} true`)
  }
  await drawn(LOGO.openrouter, 'openrouter/auto')
  await clock.advance(3000)
  model = 'x-ai/grok-4'
  await clock.advance(3000)
  await drawn(MAKER['x-ai']!, 'x-ai/grok-4')
  rounds = [{ ok: true, model, cost: 0.25, usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 7 } }]
  await clock.advance(3000)
  await drawn(MAKER['x-ai']!, 'x-ai/grok-4')
  expect(await usageText($)).toBe('OpenRouter | 1 agent · 100 in · 7 out · about $0.25')
  const pane = await $.ui.mount({ plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', props: paneProps, surface: 'desktop' })
  await pane.press({ key: 'open-o1-0' })
  expect((await pane.find({ type: 'Text', text: /grok.*about \$0\.25/ })) !== undefined).toBe(true)
  await pane.unmount()
})

// The second is what the second command asks for; its run already names qwen/q, and its folder sorts last or first.
for (const asked of ['qwen/q', 'openrouter/auto']) test(`one brief sent to x-ai/g and ${asked} keeps each icon on its own run`, async ($, on) => {
  // The folders' random ends put the second model's run first.
  const clock = guestWorld(on, ['110324-openrouter-b-aaaa', '110324-openrouter-b-bbbb'],
    path => ({ model: path.includes('aaaa') ? 'qwen/q' : 'x-ai/g', rounds: [] }))
  await $.session.start(START)
  const command = 'python3 openrouter.py --brief b.md --model x-ai/g &\npython3 openrouter.py --brief b.md --model ' + asked
  await $.tool.run({ tool: 'Bash', tool_use_id: 'o2', command, input: { command } } as never)
  await clock.advance(3000)
  const row = await $.ui.mount({
    plugin: 'agentstrip', component: 'ToolUse', requestId: 'o2', surface: 'desktop',
    props: { tool_use_id: 'o2', tool: 'Bash', input: { command }, isRunning: false, isErrored: false, isInterrupted: false },
  })
  expect((await row.findAll({ type: 'Svg' })).filter((_, i) => i % 2 === 0).map(s => s.props.alt).join()).toBe('x-ai/g,qwen/q')
  await row.unmount()
})

test('the first line of a helper agent\'s prompt holds the launcher\'s options', () => {
  expect(taskOf('--cwd "/a b/c" --model=x/y --effort \'low\'\nRead it.\n--not an option')).toEqual({
    options: ['--cwd', '/a b/c', '--model=x/y', '--effort', 'low'], brief: 'Read it.\n--not an option', model: 'x/y',
  })
  expect(taskOf('--model "x/y"\nGo').model).toBe('x/y')
  expect(taskOf('What is\n--this?')).toEqual({ options: [], brief: 'What is\n--this?', model: '' })
  expect(seatOf('agentstrip:pi')).toBe('pi')
  expect(seatOf('general-purpose') ?? seatOf('other:pi') ?? seatOf()).toBe(undefined)
})

test('another program answers a helper agent, Claude\'s model never does', async ($, on) => {
  on('state.get', (_, e, next) => next(e))
  on('clock.now', () => ({ value: 1_000_000 }))
  on('clock.after', () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('fs.read', () => { throw new Error('no such file') })
  const written: string[] = []
  on('fs.write', (_, e) => { written.push(`${e.path.split(/[\\/]/).pop()}|${(e as { text?: string; data?: string }).text ?? (e as { data?: string }).data}`); return { value: undefined } as never })
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'abcdefgh123' }))
  on('agent.list', () => ({ value: [{ id: 'abcdefgh123', type: 'agentstrip:pi', status: 'running' }] }) as never)
  on('session.messages', () => ({ value: [{ role: 'user', text: '--effort off\nFind it.', toolUses: [] }] }) as never)
  let handback: string | undefined
  on('env.get', () => ({ value: handback }) as never)
  let decision = 'allow'
  on('tool.check', () => ({ decision, reason: 'a rule says no' }) as never)
  let argv: readonly string[] = []
  let code = 0
  on('process.spawn', async function* (_, e) {
    argv = e.argv
    yield (code ? { stream: 'stderr', text: 'ask.py: it broke' } : { stream: 'stdout', text: 'Found\n\n[pi | model: q | run-dir: /r/one]' }) as never
    return { value: { code, signal: null } } as never
  })
  let asked = 0
  on('turn.step', async function* (_, e) { asked++; return { turnId: e.turnId, index: e.index, answer: 'Claude', toolUses: [], stopReason: 'end_turn', usage: null } as never })
  const ask = (prompt: string, more = {}) =>
    $.agent.spawn({ tool_use_id: 't1', prompt, description: 'Find: It', subagentType: 'agentstrip:pi', background: true, permissionMode: 'auto', ...more } as never)
  const resume = { agentId: 'abcdefgh123' }
  await ask('--effort off\nFind it.')
  const step = async (turnId: string, index: number) => {
    const run = $.turn.step({ turnId, index, model: 'claude-haiku-5-5', messageCount: 1, agentId: 'abcdefgh123' } as never)
    let piece = await run.next()
    while (!piece.done) piece = await run.next()
    return piece.value as TurnStepResult
  }
  // Auto mode takes the report through a tool; where that is missing, the next step says the same as text, without a second run.
  expect((await step('one', 0)).toolUses).toEqual([{ name: 'SubagentHandback', input: { message: 'Found\n\n[pi | model: q]' } }])
  expect(argv.slice(2).join(' ')).toMatch(/^pi --effort off --brief .*abcdefgh-find-it\.md$/)
  expect(written.join()).toBe('abcdefgh-find-it.md|Find it.')
  argv = []
  expect((await step('one', 1)).answer).toMatch(/^Found/)
  expect(argv.length).toBe(0)
  // A follow-up goes on in the same conversation, with the new question. The messages still end with the old one.
  await ask('And now?', { resume, permissionMode: 'default' })
  expect((await step('next', 0)).answer).toMatch(/^Found/)
  expect(argv.slice(-2).join(' ')).toBe('--run-dir /r/one')
  expect(written.at(-1)).toBe('abcdefgh-find-it.md|And now?')
  // With the report tool turned off, auto mode takes the plain text too.
  handback = '1'
  await ask('And now?', { resume })
  expect((await step('off', 0)).answer).toMatch(/^Found/)
  handback = undefined
  await ask('And now?', { resume, permissionMode: 'default' })
  await step('back', 0)
  expect((await step('lost', 0)).answer).toBe('The follow-up did not arrive. Send it again.')
  code = 1
  await ask('Again', { resume })
  expect((await step('two', 0)).toolUses[0]!.input).toEqual({ message: 'ask.py: it broke' })
  // What may write needs an allow rule, unless auto mode reviewed the prompt.
  decision = 'ask'
  argv = []
  await ask('--write auto\nBuild', { resume, permissionMode: 'default' })
  expect((await step('write', 0)).answer).toMatch(/^Not started: --write/)
  expect(argv.length).toBe(0)
  await ask('--write auto\nBuild', { resume })
  await step('write-auto', 0)
  expect(argv.includes('--write')).toBe(true)
  // A deny rule for the command holds, though no Bash call is made.
  decision = 'deny'
  argv = []
  await ask('Again', { resume })
  expect((await step('three', 0)).toolUses[0]!.input).toEqual({ message: 'Not started: a rule says no' })
  expect(argv.length + asked).toBe(0)
})

test("a stop from Claude Code's own list is not told as a start that failed", () => {
  expect(whyCut('HooksError: agentstrip: $.process.spawn(python3) aborted')).toBe('It was stopped.')
  expect(whyCut(new Error('no python3'))).toBe('It could not be started: Error: no python3')
})

test('a helper\'s report is not shown in the chat, and no other message is touched', async ($, on) => {
  let drawn = false
  on('ui.render', { component: 'UserMessage' }, (_, e, next) => { drawn = true; return next(e) })
  const text = 'Note: The classifier was unavailable.\n\n  PLUM\n  \n  [pi | model: qwen4-35b]'
  expect(isReport('agentstrip:pi', 'ask.py: it broke')).toBe(true)
  expect(isReport('my-qwen', text) && isReport('kimi', 'Hi\n\n[OpenRouter model: x/y] cost $0.002')).toBe(true)
  expect(isReport('Sonnet', '[pi | model: x] is what it said.\nBye')).toBe(false)
  const shows = async (props: object) => {
    drawn = false
    const row = await $.ui.mount({ plugin: 'agentstrip', component: 'UserMessage', requestId: 'm1', surface: 'desktop', props: { origin: { kind: 'peer' }, isExpanded: false, text, ...props } } as never)
    await row.unmount()
    return drawn
  }
  expect(await shows({ from: { name: 'agentstrip:pi' } })).toBe(false)
  // The full transcript (ctrl+o) still has it.
  expect(await shows({ from: { name: 'agentstrip:pi' }, isExpanded: true })).toBe(true)
  expect(await shows({ from: { name: 'Sonnet' }, text: 'Done.' })).toBe(true)
  expect(await shows({})).toBe(true)
})
