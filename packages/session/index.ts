import { check, integer } from '../contracts/data.js'
import type {
  BatchSource,
  CommittedBatch,
  FrameResult,
  InputPort,
  PlayerIntent,
} from '../contracts/protocol.js'
import { LocalQueue } from '../input/index.js'
import { OutputAdapter } from '../output/index.js'
import type { ObservationPort, Projection, Topic } from '../output/index.js'
import type { Simulation } from '../simulation/index.js'
import type { Schema, Snapshot, WorldState } from '../simulation/world.js'

type Project<S extends Schema, R, I, E> = (
  state: WorldState<S>,
  player: number,
  frame?: FrameResult,
) => Projection<R, I, E>
type Reader<R, I, E> = (player: number, frame?: FrameResult, overview?: boolean) => Projection<R, I, E>
export type Seat<R, I, E> = { input: InputPort; output: ObservationPort<R, I, E> }
interface Access {
  player: number
  active: boolean
}

// This is the trusted driver. Only the narrow seat object is passed to clients.
export class Session<S extends Schema, R extends { id: number }, I, E> {
  readonly #sim: Simulation<S>
  readonly #source: BatchSource
  readonly #queue: LocalQueue | null
  readonly #output: OutputAdapter<Reader<R, I, E>, R, I, E>
  readonly #prepare: () => Reader<R, I, E>
  readonly #access = new Map<string, Access>()
  readonly #players: number[]
  #recording: { start: Snapshot<S>; batches: CommittedBatch[]; next: number } | null = null
  constructor(
    sim: Simulation<S>,
    project: Project<S, R, I, E> | { detached: Reader<R, I, E> },
    source?: BatchSource,
    pending?: CommittedBatch,
  ) {
    this.#sim = sim
    const state = sim.inputCursor()
    this.#players = state.players
    this.#queue = source ? null : new LocalQueue(state.players, state.nextTick, state.sequence)
    if (pending) {
      check(
        this.#queue && pending.tick === state.nextTick && Array.isArray(pending.commands),
        'INVALID_PENDING',
      )
      for (const command of pending.commands) check(this.#queue.receive(command), 'DUPLICATE_PENDING')
    }
    this.#source = source ?? this.#queue!
    const invoke = (reader: Reader<R, I, E>, player: number, frame?: FrameResult, overview?: boolean) =>
      reader(player, frame, overview)
    if (typeof project === 'function') {
      // Arbitrary extensions only ever see detached snapshots. All seats
      // of the same frame share the cost of one snapshot.
      this.#prepare = () => {
        const snapshot = sim.capture().state
        return (player, frame) => project(snapshot, player, frame)
      }
      this.#output = new OutputAdapter(this.#prepare(), invoke)
    } else {
      this.#prepare = () => project.detached
      this.#output = new OutputAdapter(project.detached, { detached: invoke })
    }
  }
  get nextTick() {
    return this.#sim.nextTick
  }
  get ended() {
    return this.#sim.ended
  }
  observe(id: string, player: number, topics: Topic[] = ['state', 'events'], overview = false) {
    check(this.#players.includes(player), 'UNKNOWN_PLAYER')
    const port = this.#output.register(
      { id, player, topics, overview },
      this.#access.size ? undefined : this.#prepare(),
    )
    this.#access.set(id, { player, active: true })
    return port
  }
  openSeat(id: string, player: number): Seat<R, I, E> {
    check(this.#queue, 'READ_ONLY_SOURCE')
    const output = this.observe(id, player)
    const token = this.#access.get(id)!
    const input = this.#queue.bind(player)
    return Object.freeze({
      output,
      input: Object.freeze({
        submit: (intent: PlayerIntent) => {
          check(token.active, 'REVOKED')
          check(!this.ended, 'GAME_OVER')
          return input.submit(intent)
        },
      }),
    })
  }
  revoke(id: string) {
    const token = this.#access.get(id)
    if (token) token.active = false
    this.#access.delete(id)
    this.#output.revoke(id)
  }
  close() {
    for (const id of this.#access.keys()) this.revoke(id)
  }
  advance(): 'ready' | 'waiting' | 'end' {
    return this.#advance(true)
  }
  // A synchronous block of local ticks between bot decisions. No external
  // source is polled here. Any active subscription retains per-frame delivery.
  advanceLocal(count: number): number {
    check(this.#queue, 'READ_ONLY_SOURCE')
    return this.advanceBlock(count)
  }
  // A synchronous host may skip intermediate output projections when nobody
  // subscribes. The simulation still commits and records each individual tick.
  advanceBlock(count: number, audit?: (frame: FrameResult) => void): number {
    integer(count, 'local ticks', 0, 10000)
    const subscribed = this.#output.subscribed
    const first = this.nextTick
    while (!this.ended && this.nextTick - first < count) {
      const final = this.nextTick - first + 1 === count
      check(this.#advance(final || subscribed, audit) === 'ready', 'LOCAL_INPUT_NOT_READY')
    }
    return this.nextTick - first
  }
  #advance(publish: boolean, audit?: (frame: FrameResult) => void): 'ready' | 'waiting' | 'end' {
    if (this.ended) return 'end'
    const input = this.#source.read(this.nextTick)
    if (input.kind === 'waiting') return 'waiting'
    if (input.kind === 'end') {
      check(input.endTickExclusive === this.nextTick, 'INCORRECT_END_TICK')
      return 'end'
    }
    if (this.#recording) check(this.#recording.next === this.nextTick, 'RECORDING_GAP')
    const frame = this.#sim.step(input.batch)
    this.#queue?.committed(input.batch)
    if (this.#recording) {
      this.#recording.next++
      if (input.batch.commands.length) this.#recording.batches.push(structuredClone(input.batch))
    }
    if (this.#access.size && (publish || this.#sim.ended)) this.#output.publish(this.#prepare(), frame)
    audit?.(frame)
    return 'ready'
  }
  // Trusted persistence ports. Nothing here is attached to a player seat.
  capture() {
    return this.#sim.capture()
  }
  pending(): CommittedBatch {
    const input = this.#queue?.read(this.nextTick)
    check(input?.kind === 'ready', 'READ_ONLY_SOURCE')
    return structuredClone(input.batch)
  }
  // Export a prefix without stopping the recorder or allocating one object per empty tick.
  recording() {
    const data = this.#recording
    check(data, 'NOT_RECORDING')
    check(data.next === this.nextTick, 'RECORDING_GAP')
    return {
      start: structuredClone(data.start),
      batches: structuredClone(data.batches),
      endTickExclusive: this.nextTick,
      finalHash: this.#sim.stateHash(),
    }
  }
  startRecording() {
    check(!this.#recording, 'ALREADY_RECORDING')
    this.#recording = { start: this.#sim.capture(), batches: [], next: this.nextTick }
  }
  finishRecording() {
    const data = this.#recording
    check(data, 'NOT_RECORDING')
    this.#recording = null
    check(data.next === this.nextTick, 'RECORDING_GAP')
    // Empty ticks are implicit during play. Materialize all ticks only
    // when handing off a tape, preserving the sealed, dense wire format.
    const batches: CommittedBatch[] = []
    let index = 0
    for (let tick = data.start.state.nextTick; tick < this.nextTick; tick++) {
      const next = data.batches[index]
      if (next?.tick === tick) {
        batches.push(next)
        index++
      } else batches.push({ tick, commands: [] })
    }
    return {
      start: data.start,
      batches,
      endTickExclusive: this.nextTick,
      finalHash: this.#sim.stateHash(),
    }
  }
  stateHash() {
    return this.#sim.stateHash()
  }
}
