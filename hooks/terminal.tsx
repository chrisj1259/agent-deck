import type { Elements } from 'claude-code'

import type { Agent, Ending, HandOff, Limits, Move } from '../types'
import {
  askedLine, duration, flow, grouped, handOffTotal, isClaudes, isLive, isQuiet, isRelay, lineOf, modelName, movedLine, price, sizeOf, timeOf, usageOf, whenOf, whoOf,
} from './logic'

type Strip = {
  list: Agent[]
  now: number
  open: string[]
  usage: ReturnType<typeof usageOf>
  limits: Limits
  note: string
  /** Whether the local model can be unloaded, or was. */
  memory: string
  handOffs: HandOff[]
  isHandOffs: boolean
  moves: Map<string, Move>
  /** Above the prompt, not beside the chat: every line costs the chat one. */
  isInline: boolean
  canOpenFiles: boolean
  /** An agent's transcript is in the main view now. */
  isViewing: boolean
  toggle: (id: string) => unknown
  free: () => unknown
  stop: (id: string) => unknown
  view: (id?: string) => unknown
  pick: (tab: 'agents' | 'handoffs') => unknown
  openFile: (path: string, how: '-t' | '-R') => unknown
}

// A terminal has no logos and may have no color, so each state has its own sign.
const SIGN = { running: '●', waiting: '○', quiet: '◐', done: '✓', failed: '✗', stopped: '■' }
const BAR = 20

/** The chat's line for a helper that failed or was stopped: the engine only knows that its turn ended, and says "finished". */
export const drawEnding = ({ Box, Text }: Pick<Elements['terminal'], 'Box' | 'Text'>, a: Ending, took: string) => (
  <Box marginTop={1}>
    <Text>
      <Text {...(a.status === 'failed' ? { color: 'error' } as const : { dimColor: true })}>{SIGN[a.status]}</Text>
      {` Agent "${a.name}" ${a.status === 'failed' ? `failed: ${a.step}` : 'was stopped'}`}
      <Text dimColor>{took && ` · ${took}`}</Text>
    </Text>
  </Box>
)

/** The strip for a terminal: whole cells, one line per agent, no cards. */
export function drawTerminal({ Box, Text, Button }: Pick<Elements['terminal'], 'Box' | 'Text' | 'Button'>, d: Strip) {
  const { list, now, open } = d
  const { running, finished } = grouped(list)

  const row = ({ agent: a, depth }: { agent: Agent; depth: number }) => {
    const live = isLive(a)
    const isOpen = open.includes(a.id)
    const quiet = isQuiet(list, a, now)
    const color = quiet ? 'warning' : a.status === 'failed' ? 'error' : undefined
    const tone = color ? { color } as const : { dimColor: true }
    const who = whoOf(a)
    // Beside the chat there are about 40 cells, so what it does now, or why it failed, gets a line of its own.
    const isTall = !d.isInline && (live || a.status === 'failed')
    const time = a.status === 'failed' ? 'Failed' : a.status === 'stopped' ? 'Stopped' : timeOf(list, a, now)
    const move = d.moves.get(a.id)
    const facts = [
      a.status === 'failed' || a.status === 'stopped' ? duration((a.end ?? now) - a.start) : '',
      isRelay(a) && (a.tokens || a.input) ? `Relay ${flow(a.tokens, a.input)}` : flow(a.tokens, a.input),
      a.cost ? price(a.cost) : '',
    ].filter(Boolean).join(' · ')
    const notes = [
      move ? movedLine(move) : '',
      isRelay(a) ? `Relayed by ${modelName(a.model)}.` : '',
      a.asked && modelName(a.asked) !== modelName(a.model) ? `You asked for ${modelName(a.asked)}; it ran on ${modelName(a.model)}.` : '',
      askedLine(a),
    ].filter(Boolean).join(' ')
    return (
      <Box key={`row-${a.id}`} flexDirection="column" paddingLeft={depth * 2}>
        <Box flexDirection="row" gap={1}>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            {/* The Box makes a long line end in dots; a Button's bare text would wrap. */}
            <Button key={`open-${a.id}`} plain label={`${a.name}, ${who}, details`} onPress={() => d.toggle(a.id)}>
              <Box width="100%" flexDirection="column">
                <Text wrap="truncate-end">
                  <Text {...tone}>{SIGN[quiet ? 'quiet' : a.status]}</Text>
                  <Text bold={live}>{` ${a.name}`}</Text>
                  {!isTall && <Text dimColor>{`  ${who} · ${lineOf(list, a)}`}</Text>}
                </Text>
                {isTall && <Text dimColor wrap="truncate-end">{`  ${isOpen ? who : `${lineOf(list, a)} · ${who}`}`}</Text>}
              </Box>
            </Button>
          </Box>
          <Box flexShrink={0}><Text {...tone}>{time}</Text></Box>
          {live && a.isBackground && (
            <Box flexShrink={0}>
              {a.isStopping ? <Text dimColor>Stopping</Text> : <Button key={`stop-${a.id}`} plain onPress={() => d.stop(a.id)}>Stop</Button>}
            </Box>
          )}
        </Box>
        {isOpen && (
          <Box flexDirection="column" paddingLeft={3} marginBottom={1}>
            <Text maxLines={6}>{`${a.status === 'stopped' ? 'Last step: ' : ''}${lineOf(list, a)}`}</Text>
            {facts && <Text dimColor>{facts}</Text>}
            {notes && <Text dimColor>{notes}</Text>}
            {isClaudes(a) && <Button key={`view-${a.id}`} plain onPress={() => d.view(a.id)}>View transcript →</Button>}
          </Box>
        )}
      </Box>
    )
  }

  const handOff = (c: HandOff) => {
    const time = c.phase === 'working' ? 'Reading' : c.phase === 'failed' ? 'Failed' : new Date(c.startedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    return (
      <Box key={`hand-${c.id}`} flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Button key={`hand-open-${c.id}`} plain label={`${c.label}, details`} onPress={() => d.toggle(`h-${c.id}`)}>
              <Box width="100%"><Text wrap="truncate-end">{c.label}<Text dimColor>{`  ${sizeOf(c)}`}</Text></Text></Box>
            </Button>
          </Box>
          <Box flexShrink={0}><Text {...(c.phase === 'failed' ? { color: 'error' } as const : { dimColor: true })}>{time}</Text></Box>
        </Box>
        {open.includes(`h-${c.id}`) && (
          <Box flexDirection="column" paddingLeft={3} marginBottom={1}>
            {c.notes && <Text maxLines={12}>{c.notes}</Text>}
            <Text dimColor>{[c.state, c.usd === null ? '' : `Haiku ${price(c.usd)}`].filter(Boolean).join(' · ')}</Text>
            {d.canOpenFiles && c.detail && <Button key={`hand-notes-${c.id}`} plain onPress={() => d.openFile(c.detail!, '-t')}>Open notes →</Button>}
            {d.canOpenFiles && c.full && <Button key={`hand-full-${c.id}`} plain onPress={() => d.openFile(c.full!, '-R')}>Show full text in Finder →</Button>}
          </Box>
        )}
      </Box>
    )
  }

  const tab = (key: 'agents' | 'handoffs', words: string) => {
    const isOn = d.isHandOffs === (key === 'handoffs')
    return (
      <Button key={`tab-${key}`} plain label={isOn ? `${words}, selected` : words} onPress={() => d.pick(key)}>
        <Text bold={isOn} underline={isOn} dimColor={!isOn}>{words}</Text>
      </Button>
    )
  }
  const more = (key: string, left: number) => left > 0 && <Button key={key} plain dimColor onPress={() => d.toggle(key)}>{`Show ${left} more`}</Button>

  // Above the prompt Finished starts folded, so it has a key of its own there.
  const foldKey = d.isInline ? 'inline-Finished' : 'fold-Finished'
  const isFolded = open.includes(foldKey) !== d.isInline
  // Counted by top rows, so a helper is never cut from its parent.
  const tops = finished.flatMap((r, i) => (r.depth === 0 ? [i] : []))
  const cut = open.includes('all-Finished') ? undefined : tops[5]
  const hands = open.includes('all-hand') ? d.handOffs : d.handOffs.slice(0, 8)
  const gap = d.isInline ? 0 : 1

  return (
    <Box flexDirection="column" gap={gap} paddingX={1}>
      {d.handOffs.length > 0 && <Box flexDirection="row" gap={2}>{tab('agents', 'Agents')}{tab('handoffs', 'Hand-offs')}</Box>}
      {/* Esc in a running agent's transcript stops that agent, so there is a safe way back. */}
      {d.isViewing && <Button key="back" plain onPress={() => d.view()}>← Main chat</Button>}
      {d.note && <Text color="error">{d.note}</Text>}
      {d.isHandOffs && (
        <Box flexDirection="column">
          <Text dimColor wrap="truncate-end">{`Read by Haiku ${d.handOffs.length}  ${handOffTotal(d.handOffs)}`}</Text>
          {hands.map(handOff)}
          {more('all-hand', d.handOffs.length - hands.length)}
        </Box>
      )}
      {!d.isHandOffs && list.length === 0 && <Text dimColor>No agents yet. They appear here when Claude starts one.</Text>}
      {!d.isHandOffs && running.length > 0 && (
        <Box flexDirection="column">
          <Text dimColor>{`Running ${running.length}`}</Text>
          {running.map(row)}
        </Box>
      )}
      {!d.isHandOffs && finished.length > 0 && (
        <Box flexDirection="column">
          <Button key="fold-Finished" plain label={`Finished, ${finished.length}`} onPress={() => d.toggle(foldKey)}>
            <Text dimColor>{`Finished ${finished.length} ${isFolded ? '▸' : '▾'}`}</Text>
          </Button>
          {!isFolded && finished.slice(0, cut).map(row)}
          {!isFolded && cut !== undefined && more('all-Finished', tops.length - 5)}
        </Box>
      )}
      {!d.isHandOffs && d.usage.length > 0 && (
        <Box flexDirection="column">
          {!d.isInline && <Text dimColor>Usage</Text>}
          {d.usage.map(u => (
            <Box key={`usage-${u.brand}`} flexDirection="column">
              <Text wrap="truncate-end">
                {u.name}
                <Text dimColor>{`  ${[u.facts, ...(d.isInline && u.brand === 'codex' ? d.limits.meters.map(m => `${m.name} ${m.percent}%`) : [])].join(' · ')}`}</Text>
              </Text>
              {u.brand === 'local' && d.memory === 'Unload model' && <Button key="free" plain label="Unload the local model from memory" onPress={() => d.free()}>Unload model</Button>}
              {u.brand === 'local' && d.memory && d.memory !== 'Unload model' && <Text dimColor>{`  ${d.memory}`}</Text>}
              {!d.isInline && u.relay && <Text dimColor>{`  Claude relay: ${u.relay}`}</Text>}
              {!d.isInline && u.brand === 'codex' && d.limits.meters.map(m => (
                <Box key={m.name} flexDirection="column" paddingLeft={2}>
                  <Text wrap="truncate-end">{m.name}<Text dimColor>{`  ${whenOf('Resets', m.resetsAt, now)}`}</Text></Text>
                  <Box flexDirection="row" gap={1}>
                    <Box width={BAR} height={1} backgroundColor="rate_limit_empty">
                      <Box width={Math.round(Math.min(100, m.percent) / 100 * BAR)} height={1} backgroundColor="rate_limit_fill" />
                    </Box>
                    <Text>{`${m.percent}%`}</Text>
                  </Box>
                </Box>
              ))}
              {!d.isInline && u.brand === 'codex' && d.limits.meters.length > 0 && <Text dimColor>{`  ${whenOf('Limits last reported', d.limits.at, now)}`}</Text>}
            </Box>
          ))}
        </Box>
      )}
    </Box>
  )
}
