import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import type { Agent, HandOff } from '../types'

const agent = (id: string, more: Partial<Agent> = {}): Agent => ({
  id, toolUseIds: [], brand: 'claude', name: id, model: 'claude-sonnet-5-6', isBackground: true,
  status: 'running', step: 'Running a command', tokens: 0, start: 0, seen: 0, ...more,
})
const card: HandOff = {
  id: 'h1', session: 's', label: 'big.log', before: 9000, after: 900, usd: 0.02, startedAt: 0, phase: 'done',
  state: 'Claude used the notes', notes: 'Three errors.', detail: '/d/n.md', full: '/x/big.log',
}
const seed = (on: On, values: Record<string, unknown>) => {
  on('session.id', () => ({ value: 's' }))
  on('state.get', (_, e, next) => (e.key in values ? { value: { value: values[e.key], version: 1 } } as never : next(e)))
}
const open = ($: Engine, placement: 'dock' | 'inline', view = {}, isFocused = false) => $.ui.mount({
  plugin: 'agentstrip', component: 'Pane', requestId: 'agentstrip', surface: 'terminal',
  props: { title: 'Agents', isFocused, bodyColumns: 60, placement, scroll: { offset: 0, bodyRows: 40 }, view },
})

const LIST = [
  agent('lead', { step: 'Starting a helper' }), agent('helper', { parentId: 'lead', seen: 200_000 }), agent('silent'),
  agent('bad', { status: 'failed', step: 'No such file', end: 9 }),
  agent('gpt', { brand: 'codex', model: 'gpt-6.2-sol', status: 'done', rounds: 0, step: 'Looks fine', end: 8, tokens: 7, input: 12_900 }),
]

test('each agent is one line with its sign, who runs it and its step', async ($, on) => {
  seed(on, { agents: { shape: 'agents-2', value: LIST }, now: 200_000 })
  const pane = await open($, 'dock')
  const line = async (id: string) => (await pane.find({ type: 'Button', key: `open-${id}` }))?.text
  expect(await line('lead')).toBe('● lead  Sonnet · Waiting on helper')
  expect(await line('silent')).toBe('◐ silent  Sonnet · Running a command')
  expect(await line('bad')).toBe('✗ bad  Sonnet · No such file')
  // No logo here, so the line itself says it was Codex.
  expect(await line('gpt')).toBe('✓ gpt  Codex gpt-6.2-sol · Looks fine')
  expect((await pane.find({ type: 'Button', key: 'stop-helper' })) !== undefined).toBe(true)
  expect((await pane.find({ type: 'Button', key: 'stop-bad' })) === undefined).toBe(true)
  await pane.unmount()
})

const MODEL = 'qwen/qwen4-35b-a3b-instruct-2507-mlx-8bit'
const local = (id: string, more: Partial<Agent> = {}) => agent(id, { brand: 'local', model: MODEL, rounds: 0, seen: 200_000, ...more })
const LOCAL = [
  local('reads', { step: 'Reading files' }),
  local('queued', { status: 'waiting', step: 'Waiting for the local model', seen: 0 }),
  local('good', { status: 'done', step: 'Two files use it', end: 8, tokens: 900, input: 12_000 }),
  local('off', { status: 'failed', step: "LM Studio's server is off", end: 9, model: '' }),
  local('ended', { status: 'stopped', step: 'Thinking', end: 9 }),
]

test('an OpenRouter run goes by its model, and by name before there is one', async ($, on) => {
  const routed = (id: string, model: string) => agent(id, { brand: 'openrouter', model, rounds: 0, seen: 200_000 })
  seed(on, { agents: { shape: 'agents-2', value: [routed('auto', ''), routed('grok', 'x-ai/grok-4')] }, now: 200_000 })
  const pane = await open($, 'dock')
  const line = async (id: string) => (await pane.find({ type: 'Button', key: `open-${id}` }))?.text
  expect(await line('auto')).toBe('● auto  OpenRouter · Running a command')
  expect(await line('grok')).toBe('● grok  x-ai/grok-4 · Running a command')
  await pane.unmount()
})

test('a local run goes by its model in every state', async ($, on) => {
  seed(on, { agents: { shape: 'agents-2', value: LOCAL }, now: 200_000, open: ['good'] })
  const pane = await open($, 'dock')
  const line = async (id: string) => (await pane.find({ type: 'Button', key: `open-${id}` }))?.text
  const has = async (key: string) => (await pane.find({ type: 'Button', key })) !== undefined
  expect(await line('reads')).toBe(`● reads  ${MODEL} · Reading files`)
  // Waiting its turn is not going quiet, however long it takes.
  expect(await line('queued')).toBe(`○ queued  ${MODEL} · Waiting for the local model`)
  expect(await line('good')).toBe(`✓ good  ${MODEL} · Two files use it`)
  // The server never said which model it has.
  expect(await line('off')).toBe("✗ off  Local · LM Studio's server is off")
  expect(await line('ended')).toBe(`■ ended  ${MODEL} · Thinking`)
  expect([await has('stop-reads'), await has('stop-queued'), await has('stop-good'), await has('view-good')].join()).toBe('true,true,false,false')
  expect((await pane.find({ type: 'Text', text: `Claude asked it on your local model server. Model: ${MODEL}.` })) !== undefined).toBe(true)
  await pane.unmount()
})

test('Usage gives local runs their tokens, with no cost or limits', async ($, on) => {
  const limits = { at: new Date(0).toISOString(), meters: [{ name: 'Weekly limit', percent: 40, resetsAt: new Date(9).toISOString() }] }
  const done = LOCAL.filter(a => a.id === 'good')
  seed(on, { agents: { shape: 'agents-2', value: [...LIST, ...done] }, codexLimits: { shape: 'limits-1', value: limits }, now: 200_000 })
  const pane = await open($, 'inline')
  expect((await pane.find({ type: 'Text', text: /^Local/ }))?.text).toBe('Local  1 agent · 12k in · 900 out')
  expect((await pane.find({ type: 'Text', text: /^Codex/ }))?.text).toBe('Codex  1 agent · 13k in · 7 out · Weekly limit 40%')
  expect((await pane.find({ type: 'Button', key: 'free' }))?.text).toBe('Unload model')
  await pane.unmount()
})

test('above the prompt the finished ones start folded', async ($, on) => {
  seed(on, { agents: { shape: 'agents-2', value: LIST }, now: 200_000 })
  const pane = await open($, 'inline')
  expect((await pane.find({ type: 'Button', key: 'open-lead' })) !== undefined).toBe(true)
  expect((await pane.find({ type: 'Button', key: 'open-bad' })) === undefined).toBe(true)
  await pane.unmount()
})

test('only the first five finished families show, each with its helpers', async ($, on) => {
  const many = Array.from({ length: 7 }, (_, i) => agent(`a${i}`, { status: 'done', start: i, end: i }))
  seed(on, { agents: { shape: 'agents-2', value: [...many, agent('kid', { parentId: 'a2', status: 'done', start: 2, end: 2 })] }, now: 9 })
  const pane = await open($, 'dock')
  expect((await pane.find({ type: 'Button', key: 'all-Finished' }))?.text).toBe('Show 2 more')
  expect((await pane.find({ type: 'Button', key: 'open-kid' })) !== undefined).toBe(true)
  expect((await pane.find({ type: 'Button', key: 'open-a1' })) === undefined).toBe(true)
  await pane.unmount()
})

test('hand-offs have their tab, notes and links', async ($, on) => {
  seed(on, { cards: [card], tab: 'handoffs', open: ['h-h1'] })
  const pane = await open($, 'dock')
  expect((await pane.find({ type: 'Text', text: /^Three errors/ })) !== undefined).toBe(true)
  // The links use the Mac's own opener, so Windows has none.
  const isWindows = /^file:\/\/\/[A-Za-z]:/.test((import.meta as { url?: string }).url ?? '')
  expect((await pane.find({ type: 'Button', key: 'hand-full-h1' })) !== undefined).toBe(!isWindows)
  await pane.unmount()
})

test("a viewed agent's transcript has a way back that does not stop it", async ($, on) => {
  const asked: unknown[] = []
  seed(on, { agents: { shape: 'agents-2', value: LIST }, now: 1 })
  on('ui.view', (_, e) => { asked.push(e.agentId); return { value: {} } as never })
  const plain = await open($, 'dock')
  expect((await plain.find({ type: 'Button', key: 'back' })) === undefined).toBe(true)
  await plain.unmount()
  const pane = await open($, 'dock', { agentId: 'lead' })
  await pane.press({ key: 'back' })
  expect(asked.length === 1 && asked[0] === undefined).toBe(true)
  await pane.unmount()
})

test('with the keyboard, a Stop the person did not move to asks first', async ($, on) => {
  const stopped: unknown[] = []
  on('clock.now', () => ({ value: 1 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'b1' }))
  on('agent.call', (_, e) => { stopped.push(e.input.task_id); return { value: { result: {}, text: 'ok' } } as never })
  await $.agent.spawn({
    tool_use_id: 't', prompt: 'x', description: 'Busy', subagentType: 'general-purpose', model: 'haiku',
    provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude-opus-5-6', background: true, fork: false,
  })
  const keys = await open($, 'dock', {}, true)
  await keys.press({ key: 'stop-b1' })
  expect(stopped.length).toBe(0)
  expect((await keys.find({ type: 'Text', text: /Press Stop again/ })) !== undefined).toBe(true)
  await keys.press({ key: 'stop-b1' })
  expect(stopped.join()).toBe('b1')
  await keys.unmount()
})

test('a parent woken by its helper keeps its clock', async ($, on) => {
  let now = 1000
  on('clock.now', () => ({ value: now }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'p1' }))
  const spawn = () => $.agent.spawn({
    tool_use_id: 't', prompt: 'x', description: 'Parent job', subagentType: 'general-purpose', model: 'haiku',
    provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude-opus-5-6', background: true, fork: false,
  })
  await spawn()
  now = 31_000
  await spawn()
  const pane = await open($, 'dock')
  expect((await pane.find({ type: 'Text', text: /^30s$/ })) !== undefined).toBe(true)
  await pane.unmount()
})
