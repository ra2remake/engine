import { validateLock } from '../packages/content/index.js'
import type { Pack } from '../packages/content/index.js'
import { check, digest, integer } from '../packages/contracts/data.js'
import type { Json } from '../packages/contracts/data.js'
import type { FrameResult, InputPort, PlayerIntent } from '../packages/contracts/protocol.js'
import { sparseStream } from '../packages/input/replay.js'
import { briefing } from './briefing.js'
import { scenario } from './play.js'
import type { Match } from './play.js'
import { MAX_FILE_BYTES, openRecord, writeRecord } from './records.js'
import type { Archive, Launch, Mark, Snapshot } from './records.js'
export { describe, readRecord, resolveRecord, MAX_FILE_BYTES } from './records.js'
export type { Archive, Launch } from './records.js'

type Seat = ReturnType<Match['openSeat']>
export interface BotSeat {
  input: InputPort
  output: Pick<Seat['output'], 'query'>
}
export interface BotPlugin {
  readonly botRevision: number
  readonly defaultStrategy: string
  createBot(
    id: string,
    seat: BotSeat,
    map: ReturnType<typeof briefing>,
  ): {
    readonly cadence: number
    step(tick: number): void
    save(): Json
    restore(data: Json): void
  }
}
export interface Options {
  /** The first manual strategy is the local player. Dedicated hosts can have several. */
  multiplayer?: boolean
  controllers?: BotPlugin
  file?: Archive
  strategies?: readonly string[]
  /** Post-game replay diagnostics. Never available on a live seat. */
  audit?: (frame: FrameResult) => void
}
const interval = 1800
// The local host is the sole owner of the session, recording and bot memory.
// Replays bind read-only observations and drive the same compiled simulation.
export function localMatch(
  packs: readonly Pack[],
  mapId: string,
  seed: number,
  automatic: boolean,
  options: Options = {},
) {
  const { botRevision = 1, defaultStrategy = 'manual', createBot } = options.controllers ?? {}
  const world = scenario(packs, mapId, true)
  const { compiled } = world
  const { rules, lock } = compiled
  const terrain = briefing(rules),
    players = rules.map.players
  const file = options.file && openRecord(options.file)
  const data = file?.data
  const presentationChanged = data ? validateLock(data.lock, lock).presentationChanged : false
  const save = data?.kind === 'save' ? data : undefined
  const film = data?.kind === 'replay' ? data : undefined
  if (save) check(save.revision === botRevision, 'BOT_VERSION_INCOMPATIBLE')
  const strategies = players.map((_, i) => data?.bots[i] ?? options.strategies?.[i] ?? defaultStrategy)
  const network = options.multiplayer === true
  const humanIndex = Math.max(0, strategies.indexOf('manual'))
  const auto = network ? false : (data?.auto ?? automatic)
  const first = data?.snapshot.state.nextTick ?? 0
  const replayAt = (at: Snapshot) => world.playback(at, file!.source!)
  const resume = save && world.upgradeSave(save.snapshot)
  let match = film
    ? replayAt(film.snapshot)
    : save
      ? world.restore(resume!, save.pending)
      : world.start(seed)
  if (data) {
    // Verify a migrated save against the original snapshot identity,
    // including every field of the actually restored state.
    const restored =
      resume && resume !== data.snapshot
        ? digest({ ...match.capture(), simulationHash: data.snapshot.simulationHash })
        : match.stateHash()
    check(data.tickRate === rules.tickRate && restored === data.startHash, 'SNAPSHOT_MISMATCH')
    check(data.snapshot.state.players.join(',') === players.join(','), 'PLAYER_MISMATCH')
  }
  function observers(session: Match) {
    return players.map((p) => session.observe('replay:' + p, p))
  }
  const seats = film ? [] : players.map((p) => match.openSeat('battle:' + p, p))
  function writable(player: number) {
    const i = players.indexOf(player)
    if (
      !seats[i] ||
      film ||
      match.ended ||
      (network ? strategies[i] !== 'manual' : auto || (createBot && player !== players[humanIndex]))
    )
      return
    return seats[i].input
  }
  let allVision: ReturnType<Match['observe']> | undefined
  const followers = new Map<number, ReturnType<Match['observe']>>()
  let closed = false
  let outputs = film ? observers(match) : seats.map((s) => s.output)
  if (!film && !createBot)
    check(!auto && strategies.every((id) => id === 'manual'), 'CONTROLLER_REQUIRED')
  const bots = !createBot
    ? []
    : seats.map((seat, i) => {
        if (strategies[i] === 'manual' && (network || (!auto && i === humanIndex))) return undefined
        const port = { input: seat.input, output: { query: seat.output.query } }
        const bot = createBot(strategies[i]!, port, terrain)
        integer(bot.cadence, 'bot cadence', 1)
        if (save) bot.restore(save.brains[i]!)
        return bot
      })
  if (!film) match.startRecording(MAX_FILE_BYTES)
  const checks: Mark[] = []
  const cache = new Map<number, { at: Snapshot; notes: Json }>()
  const reference = film
    ? [...film.checks.filter((c) => c.tick < film.end), { tick: film.end, hash: film.finalHash }]
    : []
  let cursor = 0,
    fault = false
  function verify() {
    if (!film) return
    const tick = match.nextTick
    fault = true
    check(!match.ended || tick === film.end, 'REPLAY_EARLY_END ' + tick)
    fault = false
    const expected = reference[cursor]
    if (!expected || tick !== expected.tick) return
    const actual = match.stateHash()
    fault = actual !== expected.hash
    check(
      !fault,
      'REPLAY_DIVERGENCE ' +
        (reference[cursor - 1]?.tick ?? first) +
        '..' +
        tick +
        ' ' +
        expected.hash +
        ' != ' +
        actual,
    )
    cursor++
  }
  verify()
  const finished = () => match.ended || match.nextTick === film?.end
  const prepared = new Map<number, ReturnType<Seat['output']['query']>>()
  function advance(count = 1) {
    check(!fault, 'REPLAY_HALTED')
    integer(count, 'ticks', 0, 10000000)
    const target = match.nextTick + count
    if (count && prepared.size) prepared.clear()
    while (!finished() && match.nextTick < target) {
      const tick = match.nextTick
      let upcoming: number[] | undefined
      let stop = Math.min(target, tick + 10000)
      if (film) stop = Math.min(stop, reference[cursor]!.tick)
      else {
        for (let i = 0; i < bots.length; i++) {
          if (!network && i === humanIndex && !auto) continue
          const bot = bots[i]
          if (!bot) continue
          if (tick % bot.cadence === 0) bot.step(tick)
          const next = tick + bot.cadence - (tick % bot.cadence)
          stop = Math.min(stop, next)
          if (count === 1 && next === target && bot.cadence > 1) (upcoming ??= []).push(i)
        }
        stop = Math.min(stop, tick + interval - ((tick - first) % interval))
      }
      match.advanceBlock(stop - tick, film ? options.audit : undefined)
      if (film) verify()
      else if ((match.nextTick - first) % interval === 0)
        checks.push({ tick: match.nextTick, hash: match.stateHash() })
      // In live play, finish the observation for an upcoming turn on
      // the commit that produced it. This separates the view cost from
      // decision spikes without stepping controllers or sending inputs
      // early. Bulk simulation and replay need no extra scheduling.
      if (upcoming && !finished())
        for (const i of upcoming) prepared.set(players[i]!, outputs[i]!.query())
    }
  }
  return Object.freeze({
    rules,
    terrain,
    labels: compiled.presentation,
    simulationHash: lock.simulationHash,
    presentationHash: lock.presentationHash,
    presentationChanged,
    players,
    strategies: Object.freeze(strategies),
    replay: film ? Object.freeze({ first, end: film.end }) : undefined,
    initialNotes: () => structuredClone(data?.notes ?? null),
    get nextTick() {
      return match.nextTick
    },
    get ended() {
      return finished()
    },
    automated(player: number) {
      return (
        !!film ||
        (network
          ? strategies[players.indexOf(player)] !== 'manual'
          : !!createBot && (player !== players[humanIndex] || auto))
      )
    },
    overview() {
      return (allVision ??= match.observe('overview', players[0]!, ['state', 'events'], true))
    },
    chart(player: number) {
      check(!closed, 'REVOKED')
      return prepared.get(player) ?? match.chart(player)
    },
    observe(player: number, inspect = false) {
      const port = outputs[players.indexOf(player)]
      check(port, 'UNKNOWN_PLAYER')
      if (inspect) {
        let feed = followers.get(player)
        if (!feed) {
          feed = match.observe('inspect:' + player, player, ['state', 'events'], false, true)
          followers.set(player, feed)
        }
        return feed
      }
      return port
    },
    send(player: number, intent: PlayerIntent) {
      const input = writable(player)
      if (!input) return false
      input.submit(intent)
      return true
    },
    sendBatch(player: number, intents: readonly PlayerIntent[]) {
      const input = writable(player)
      if (!input) return false
      input.submitMany(intents)
      return true
    },
    advance,
    saveGame(launch: Launch, notes: Json = null) {
      check(!film && !match.ended, 'CANNOT_SAVE')
      const snapshot = match.capture()
      return writeRecord({
        kind: 'save',
        launch,
        lock,
        snapshot,
        end: match.nextTick,
        auto,
        bots: strategies,
        revision: botRevision,
        brains: seats.map((_, i) => bots[i]?.save() ?? null),
        pending: match.pending(),
        notes,
        tickRate: rules.tickRate,
      })
    },
    recording(launch: Launch, competition?: Archive['competition']) {
      check(!film, 'READ_ONLY_SOURCE')
      const { start, batches, endTickExclusive, finalHash } = match.recording()
      return writeRecord({
        kind: 'replay',
        launch,
        lock,
        snapshot: start,
        end: endTickExclusive,
        auto,
        bots: strategies,
        input: sparseStream(first, endTickExclusive, batches),
        checks,
        finalHash,
        notes: data?.notes ?? null,
        ...(competition ? { competition } : {}),
        tickRate: rules.tickRate,
      })
    },
    // Optional checkpoints are derived only by replaying verified input. No
    // external index is trusted. Cache the observer's own notes alongside it.
    bookmark(notes: Json = null) {
      check(film, 'NOT_REPLAY')
      const tick = match.nextTick
      if (fault || tick === first || cache.has(tick)) return
      if (cache.size >= 10) cache.delete(cache.keys().next().value!)
      cache.set(tick, { at: match.capture(), notes: structuredClone(notes) })
    },
    // A forward UI seek can keep the current observation history when it is
    // nearer than any checkpoint. A reset always reissues the output grants.
    rewind(target: number, keepCurrent = false) {
      check(film, 'NOT_REPLAY')
      integer(target, 'target', first, film.end)
      let from = first,
        at = film.snapshot,
        notes = film.notes
      for (const [tick, stored] of cache)
        if (tick <= target && tick > from) {
          from = tick
          at = stored.at
          notes = stored.notes
        }
      if (keepCurrent && !fault && from <= match.nextTick && match.nextTick <= target) return undefined
      const next = replayAt(at)
      const ports = observers(next)
      match.close()
      match = next
      outputs = ports
      allVision = undefined
      followers.clear()
      cursor = reference.findIndex((mark) => mark.tick >= from)
      verify()
      return structuredClone(notes)
    },
    stateHash() {
      return match.stateHash()
    },
    results() {
      check(finished(), 'MATCH_IN_PROGRESS')
      return outputs.map((p) => p.query().info)
    },
    close() {
      closed = true
      prepared.clear()
      cache.clear()
      match.close()
    },
  })
}
export type LocalMatch = ReturnType<typeof localMatch>
