import { canonical, check, freeze, integer } from '../contracts/data.js'
import type { FrameResult } from '../contracts/protocol.js'

export type Topic = 'state' | 'events'
export interface Grant {
  id: string
  player: number
  topics: readonly Topic[]
  overview?: boolean
  /** Read-only inspection within one seat's sight, never an input grant. */
  inspect?: boolean
}
export interface View<Row, Info> {
  readonly nextTick: number
  readonly rows: readonly Row[]
  readonly info: Info
}
export interface Delta<Row, Info> {
  readonly kind: 'delta'
  readonly generation: number
  readonly baseTick: number
  readonly nextTick: number
  readonly rows: readonly Row[]
  readonly leftVisibility: readonly number[]
  readonly info: Info
}
export type Notice<Row, Info, Signal> =
  | { kind: 'baseline'; generation: number; view: View<Row, Info> }
  | Delta<Row, Info>
  | { kind: 'events'; generation: number; nextTick: number; events: readonly Signal[] }

export interface ObservationPort<Row, Info, Signal> {
  query(): View<Row, Info>
  entity(id: number): Row | undefined
  subscribe(topics: readonly Topic[], receive: (notice: Notice<Row, Info, Signal>) => void): () => void
}
export interface Projection<Row, Info, Signal> {
  view: View<Row, Info>
  events: readonly Signal[]
}
type Projector<S, R, I, E> = (
  state: S,
  player: number,
  frame?: FrameResult,
  overview?: boolean,
  inspect?: boolean,
) => Projection<R, I, E>

interface Subscription<R, I, E> {
  topics: Set<Topic>
  receive: (notice: Notice<R, I, E>) => void
  queued: Notice<R, I, E>[]
  scheduled: boolean
}
interface Entry<R, I, E> {
  grant: Grant
  generation: number
  active: boolean
  view: View<R, I> | undefined
  subscriptions: Set<Subscription<R, I, E>>
}

// Detached projections contain plain, acyclic data. Compare them by
// value without serializing both rows or depending on key insertion order.
// General projectors retain the canonical validation and comparison path.
export function sameData(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false
    for (let i = 0; i < left.length; i++)
      if (left[i] !== right[i] && !sameData(left[i], right[i])) return false
    return true
  }
  if (Array.isArray(right)) return false
  const a = left as Record<string, unknown>,
    b = right as Record<string, unknown>
  // Most rows have only scalar children. Let the engine enumerate their
  // shape without allocating two key arrays at every level on every tick.
  let size = 0
  for (const key in a) {
    if (!Object.hasOwn(a, key)) continue
    if (!Object.hasOwn(b, key)) return false
    const x = a[key],
      y = b[key]
    if (x !== y && !sameData(x, y)) return false
    size++
  }
  return size === Object.keys(b).length
}

function ordered(rows: readonly { id: number }[]) {
  for (let i = 1; i < rows.length; i++) if (!(rows[i - 1]!.id < rows[i]!.id)) return false
  return true
}

function difference<R extends { id: number }>(
  before: readonly R[],
  after: readonly R[],
  same: ((a: R, b: R) => boolean) | undefined,
) {
  const rows: R[] = [],
    leftVisibility: number[] = []
  // Tactical projections are in increasing entity order. Merge them in a
  // single pass without a Map entry and key/value pair per visible actor.
  if (same && ordered(before) && ordered(after)) {
    let cursor = 0
    for (const row of after) {
      while (cursor < before.length && before[cursor]!.id < row.id)
        leftVisibility.push(before[cursor++]!.id)
      const old = before[cursor]
      if (old?.id === row.id) {
        cursor++
        if (same(old, row)) continue
      }
      rows.push(row)
    }
    while (cursor < before.length) leftVisibility.push(before[cursor++]!.id)
  } else {
    const old = new Map(before.map((row) => [row.id, row]))
    for (const row of after) {
      const last = old.get(row.id)
      if (!last || !(same ? same(row, last) : canonical(row) === canonical(last))) rows.push(row)
      old.delete(row.id)
    }
    for (const id of old.keys()) leftVisibility.push(id)
  }
  // Both views were recursively sealed by the adapter.
  return { rows: Object.freeze(rows), leftVisibility: Object.freeze(leftVisibility) }
}

// Every diff operates on two already-authorized views. A concealed change can
// never be inferred from a missing raw delta, global event counter or payload.
export class OutputAdapter<State, Row extends { readonly id: number }, Info, Signal> {
  readonly #entries = new Map<string, Entry<Row, Info, Signal>>()
  readonly #projections = new Map<number | string, Projection<Row, Info, Signal>>()
  #frame: FrameResult | undefined
  #generation = 0
  #state: State
  constructor(
    state: State,
    // Ordinary projectors keep ownership of their return value. Trusted
    // detached projectors transfer freshly allocated data for us to freeze.
    private readonly project:
      | Projector<State, Row, Info, Signal>
      | { detached: Projector<State, Row, Info, Signal>; sameRow?: (a: Row, b: Row) => boolean },
    private readonly limit = 16,
    private readonly onError: (error: unknown) => void = () => {},
  ) {
    this.#state = state
    integer(limit, 'limit', 2, 1024)
  }

  #authorized(player: number, frame?: FrameResult, overview = false, inspect = false) {
    const result =
      typeof this.project === 'function'
        ? structuredClone(this.project(this.#state, player, frame, overview, inspect))
        : this.project.detached(this.#state, player, frame, overview, inspect)
    freeze(result)
    return result
  }

  #projection({ player, overview, inspect }: Grant) {
    // Neither audience grant may satisfy a player's query for the same seat.
    const key = overview ? 'overview:' + player : inspect ? 'inspect:' + player : player
    let value = this.#projections.get(key)
    if (!value) {
      value = this.#authorized(player, this.#frame, overview, inspect)
      this.#projections.set(key, value)
    }
    return value
  }

  #current(entry: Entry<Row, Info, Signal>) {
    return (entry.view ??= this.#projection(entry.grant).view)
  }

  register(grant: Grant, baseline?: State): ObservationPort<Row, Info, Signal> {
    check(!this.#entries.has(grant.id), 'DUPLICATE_GRANT')
    if (baseline !== undefined) {
      check(!this.#entries.size, 'BASELINE_WHILE_ACTIVE')
      this.#state = baseline
      this.#frame = undefined
      this.#projections.clear()
    }
    const entry: Entry<Row, Info, Signal> = {
      grant: structuredClone(grant),
      generation: ++this.#generation,
      active: true,
      view: this.#authorized(grant.player, undefined, grant.overview, grant.inspect).view,
      subscriptions: new Set(),
    }
    this.#entries.set(grant.id, entry)
    const authorize = (topic: Topic) => {
      check(entry.active, 'REVOKED')
      check(entry.grant.topics.includes(topic), 'FORBIDDEN_TOPIC')
    }
    const port: ObservationPort<Row, Info, Signal> = {
      query: () => {
        authorize('state')
        return this.#current(entry)
      },
      entity: (id) => {
        authorize('state')
        return this.#current(entry).rows.find((row) => row.id === id)
      },
      subscribe: (topics, receive) => {
        check(topics.length > 0, 'EMPTY_SUBSCRIPTION')
        for (const t of topics) authorize(t)
        const sub: Subscription<Row, Info, Signal> = {
          topics: new Set(topics),
          receive,
          queued: [],
          scheduled: false,
        }
        entry.subscriptions.add(sub)
        if (sub.topics.has('state')) this.#enqueue(entry, sub, this.#baseline(entry))
        return () => {
          entry.subscriptions.delete(sub)
          sub.queued.length = 0
        }
      },
    }
    return Object.freeze(port)
  }
  revoke(id: string) {
    const e = this.#entries.get(id)
    if (!e) return
    e.active = false
    e.view = undefined
    for (const sub of e.subscriptions) sub.queued.length = 0
    e.subscriptions.clear()
    this.#entries.delete(id)
    if (!this.#entries.size) {
      this.#projections.clear()
      this.#frame = undefined
    }
  }
  #baseline(e: Entry<Row, Info, Signal>): Notice<Row, Info, Signal> {
    return { kind: 'baseline', view: this.#current(e), generation: e.generation }
  }
  #enqueue(
    entry: Entry<Row, Info, Signal>,
    sub: Subscription<Row, Info, Signal>,
    note: Notice<Row, Info, Signal>,
  ) {
    if (sub.queued.length >= this.limit) {
      sub.queued.length = 0
      if (sub.topics.has('state')) sub.queued.push(this.#baseline(entry))
      if (note.kind === 'events') sub.queued.push(note)
    } else sub.queued.push(note)
    if (sub.scheduled) return
    sub.scheduled = true
    queueMicrotask(() => {
      sub.scheduled = false
      const queued = sub.queued.splice(0)
      for (const message of queued) {
        if (!entry.active || !entry.subscriptions.has(sub)) return
        try {
          sub.receive(message)
        } catch (error) {
          entry.subscriptions.delete(sub)
          this.onError(error)
          return
        }
      }
    })
  }
  get subscribed() {
    for (const entry of this.#entries.values()) if (entry.subscriptions.size) return true
    return false
  }
  publish(state: State, frame: FrameResult) {
    this.#state = state
    this.#frame = frame
    this.#projections.clear()
    for (const entry of this.#entries.values()) {
      // Query-only seats (notably BOTs) read the latest committed tick on
      // demand. A subscriber still receives every tick, and external
      // projectors keep their original synchronous snapshot semantics.
      if (!entry.subscriptions.size && typeof this.project !== 'function') {
        entry.view = undefined
        continue
      }
      const { view, events } = this.#projection(entry.grant)
      const previous = entry.view
      entry.view = view
      if (!entry.subscriptions.size) continue
      if (![...entry.subscriptions].some((s) => s.topics.has('state'))) {
        if (events.length)
          for (const sub of entry.subscriptions)
            this.#enqueue(entry, sub, {
              kind: 'events',
              generation: entry.generation,
              nextTick: view.nextTick,
              events,
            })
        continue
      }
      // A state subscription materializes its baseline before the first diff.
      check(previous, 'MISSING_BASELINE')
      const delta: Delta<Row, Info> = {
        kind: 'delta',
        generation: entry.generation,
        baseTick: previous.nextTick,
        nextTick: view.nextTick,
        ...difference(
          previous.rows,
          view.rows,
          typeof this.project === 'function' ? undefined : (this.project.sameRow ?? sameData),
        ),
        info: view.info,
      }
      freeze(delta)
      for (const sub of entry.subscriptions) {
        if (sub.topics.has('state'))
          this.#enqueue(entry, sub, previous.nextTick === frame.tick ? delta : this.#baseline(entry))
        if (sub.topics.has('events') && events.length)
          this.#enqueue(entry, sub, {
            kind: 'events',
            generation: entry.generation,
            nextTick: view.nextTick,
            events,
          })
      }
    }
  }
}
