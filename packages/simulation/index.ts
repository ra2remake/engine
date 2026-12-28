import {
  canonical,
  check,
  digest,
  freeze,
  identifier,
  integer,
  orderByDependencies,
  record,
} from '../contracts/data.js'
import { compareCommands, sealCommand, MAX_BATCH_COMMANDS } from '../contracts/commands.js'
import type { DeepReadonly } from '../contracts/data.js'
import type { CommittedBatch, Decision, FrameResult, Command } from '../contracts/protocol.js'
import { RANDOM_ALGORITHM } from './random.js'
import { World } from './world.js'
import type { Limits, Schema, Setup, Snapshot, WorldState, System, Scheduled } from './world.js'

type Start = { seed: number; players: readonly number[] }
const protocol = 1

function validateBoundary<S extends Schema>(s: WorldState<S>, hasAction: (id: string) => boolean) {
  integer(s.nextTick, 'nextTick')
  integer(s.nextEntityId, 'nextEntityId', 1)
  integer(s.nextEventId, 'nextEventId', 1)
  integer(s.nextActionId, 'nextActionId', 1)
  check(Array.isArray(s.entities) && Array.isArray(s.pending), 'INVALID_STATE_LIST')
  check(record(s.random.streams), 'INVALID_RANDOM_STREAMS')
  check(
    Array.isArray(s.players) &&
      record(s.sequence) &&
      s.players.length > 0 &&
      Object.keys(s.sequence).length === s.players.length,
    'INVALID_PLAYERS',
  )
  let previous = 0
  for (const p of s.players) {
    integer(p, 'player', previous + 1)
    integer(s.sequence[p], 'sequence')
    previous = p
  }
  let lastId = 0
  for (const a of s.pending) {
    integer(a.due, 'due', s.nextTick)
    integer(a.id, 'action.id', lastId + 1, s.nextActionId - 1)
    check(hasAction(a.type), 'UNKNOWN_ACTION ' + a.type)
    check(
      record(a.data) &&
        Object.values(a.data).every(
          (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v),
        ),
      'INVALID_ACTION_DATA',
    )
    lastId = a.id
  }
  if (s.outcome !== null) {
    check(record(s.outcome) && typeof s.outcome.reason === 'string', 'INVALID_OUTCOME')
    const winners = s.outcome.winners
    if (winners !== undefined)
      check(
        Array.isArray(winners) &&
          winners.length > 0 &&
          winners[0] === s.outcome.winner &&
          new Set(winners).size === winners.length &&
          winners.every((p) => s.players.includes(p)),
        'INVALID_WINNERS',
      )
    check(s.outcome.winner === null || s.players.includes(s.outcome.winner), 'INVALID_WINNER')
  }
}

const defaultLimits = { events: 16384, scheduled: 8192, actionsPerTick: 4096 }

function signature(
  rules: object,
  limits: Limits,
  ordered: readonly { id: string; version: string }[],
  content: string,
) {
  const systems = ordered.map(({ id, version }) => ({ id, version }))
  return digest({ protocol, random: RANDOM_ALGORITHM, limits, rules, systems, content })
}

// Select an archive's exact system versions before constructing a
// session. The constructor still checks the supplied snapshot itself.
export function setupHash<S extends Schema>(setup: Setup<S>) {
  return signature(
    setup.rules,
    setup.limits ?? defaultLimits,
    orderByDependencies(setup.systems),
    setup.contentHash,
  )
}

export class Simulation<S extends Schema> {
  readonly #world: World<S>
  readonly #systems: System<S>[]
  readonly #commands = new Map<string, (w: World<S>, c: Command) => string | null>()
  readonly #actions = new Map<string, (w: World<S>, a: Scheduled) => void>()
  readonly simulationHash: string
  #status: 'idle' | 'busy' | 'failed' = 'idle'
  // Only the composition root can bind a trusted, synchronous selector at
  // creation. An existing simulation never supplies a live state reference
  // to a caller. Selectors return detached data and never retain world references.
  static withReader<S extends Schema, Args extends unknown[], Result>(
    setup: Setup<S>,
    initial: Start | Snapshot<S>,
    select: (state: DeepReadonly<WorldState<S>>, ...args: Args) => Result,
  ) {
    const simulation = new Simulation(setup, initial)
    const readonlyState = <T>(state: T) => state as DeepReadonly<T>
    const read = (...args: Args) => {
      check(simulation.#status === 'idle', 'UNAVAILABLE_STATE')
      return select(readonlyState(simulation.#world.state), ...args)
    }
    return { simulation, read }
  }
  constructor(setup: Setup<S>, initial: Start | Snapshot<S>) {
    const rules = freeze(structuredClone(setup.rules))
    const limits = Object.freeze({
      ...(setup.limits ?? defaultLimits),
    })
    for (const [key, n] of Object.entries(limits)) integer(n, key, 1, 1000000)
    this.#systems = orderByDependencies(setup.systems).map((sys) => Object.freeze({ ...sys }))
    for (const sys of this.#systems) {
      for (const [id, handler] of Object.entries(sys.commands ?? {})) {
        check(!this.#commands.has(id), 'DUPLICATE_COMMAND ' + id)
        this.#commands.set(identifier(id), handler)
      }
      for (const [id, handler] of Object.entries(sys.actions ?? {})) {
        check(!this.#actions.has(id), 'DUPLICATE_ACTION ' + id)
        this.#actions.set(identifier(id), handler)
      }
    }
    this.simulationHash = signature(rules, limits, this.#systems, setup.contentHash)
    let state: WorldState<S>
    const restoring = 'protocol' in initial
    if (restoring) {
      check(
        initial.protocol === protocol && initial.simulationHash === this.simulationHash,
        'SIMULATION_INCOMPATIBLE',
      )
      canonical(initial.state)
      state = structuredClone(initial.state)
    } else {
      const players = [...initial.players].sort((a, b) => a - b)
      state = {
        nextTick: 0,
        nextEntityId: 1,
        nextEventId: 1,
        nextActionId: 1,
        players,
        sequence: Object.fromEntries(players.map((id) => [id, 0])),
        random: { seed: initial.seed, streams: {} },
        entities: [],
        pending: [],
        outcome: null,
        globals: setup.globals(),
      }
    }
    check(state.pending.length <= limits.scheduled, 'QUEUE_LIMIT')
    validateBoundary(state, (k) => this.#actions.has(k))
    this.#world = new World<S>(state, rules, limits)
    if (!restoring) {
      setup.initialize(this.#world)
      this.#world.flush()
      check(!this.#world.events.length, 'INITIAL_EVENTS_REQUIRE_A_FRAME')
    }
    validateBoundary(state, (k) => this.#actions.has(k))
    for (const sys of this.#systems) sys.validate?.(this.#world)
    canonical(state)
  }
  get nextTick() {
    return this.#world.tick
  }
  get ended() {
    return this.#world.state.outcome !== null
  }
  // A driver creating a local queue only needs the input cursor.
  inputCursor() {
    check(this.#status === 'idle', 'UNAVAILABLE_STATE')
    const { players, sequence, nextTick } = this.#world.state
    return { players: players.slice(), sequence: { ...sequence }, nextTick }
  }
  capture(): Snapshot<S> {
    check(this.#status === 'idle', 'UNAVAILABLE_STATE')
    return { protocol, simulationHash: this.simulationHash, state: structuredClone(this.#world.state) }
  }
  stateHash(): string {
    check(this.#status === 'idle', 'UNAVAILABLE_STATE')
    return digest({ protocol, simulationHash: this.simulationHash, state: this.#world.state })
  }
  // Reject the entire envelope before touching mutable state. A rule rejection
  // inside a valid envelope consumes that player's sequence, but costs no resources.
  #preflight({ tick, commands }: CommittedBatch): CommittedBatch {
    check(Array.isArray(commands) && commands.length <= MAX_BATCH_COMMANDS, 'BATCH_LIMIT')
    const state = this.#world.state
    check(tick === state.nextTick, 'WRONG_TICK')
    let prev: Command | undefined
    const accepted: Command[] = []
    const count = commands.length
    for (let i = 0; i < count; i++) {
      const c = sealCommand(commands[i]!)
      check(c.tick === tick, 'WRONG_TICK')
      check(!prev || compareCommands(prev, c) < 0, 'UNSORTED_BATCH')
      check(state.players.includes(c.playerId), 'UNKNOWN_PLAYER')
      check(c.sequence > state.sequence[c.playerId]!, 'STALE_SEQUENCE')
      prev = c
      accepted.push(c)
    }
    return { tick, commands: accepted }
  }
  step(input: CommittedBatch): FrameResult {
    check(this.#status === 'idle', 'UNAVAILABLE_STATE')
    check(!this.ended, 'GAME_OVER')
    const batch = this.#preflight(input)
    this.#status = 'busy'
    const w = this.#world,
      s = w.state
    const decisions: Decision[] = []
    try {
      w.events.length = 0
      for (const c of batch.commands) {
        const handler = this.#commands.get(c.type)
        const rejected = handler ? handler(w, c) : 'UNKNOWN_COMMAND'
        s.sequence[c.playerId] = c.sequence
        decisions.push({ playerId: c.playerId, sequence: c.sequence, rejected })
      }
      if (s.pending.length) {
        // Insertion order is part of the protocol. Partition once, and
        // avoid allocating a new list while no action has matured.
        const pending = s.pending
        let due: Scheduled[] | undefined
        for (let i = 0; i < pending.length; i++) {
          const action = pending[i]!
          if (action.due === w.tick) {
            if (!due) {
              due = []
              s.pending = pending.slice(0, i)
            }
            due.push(action)
          } else if (due) s.pending.push(action)
        }
        check(!due || due.length <= w.limits.actionsPerTick, 'ACTION_BUDGET_EXCEEDED')
        for (const action of due ?? []) {
          const handler = this.#actions.get(action.type)
          check(handler, 'UNKNOWN_ACTION ' + action.type)
          handler(w, action)
        }
      }
      for (const sys of this.#systems) sys.update?.(w)
      w.flush()
      integer(++s.nextTick, 'tick')
      const result = freeze({
        tick: batch.tick,
        nextTick: s.nextTick,
        events: w.events.slice(),
        decisions,
        outcome: s.outcome,
      })
      this.#status = 'idle'
      return result
    } catch (error) {
      this.#status = 'failed'
      throw error
    }
  }
}
