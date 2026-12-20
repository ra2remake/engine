import { canonical, check, freeze, integer } from '../contracts/data.js'
import type { FrameResult } from '../contracts/protocol.js'

export type Topic = 'state' | 'events'
export interface Grant {
  id: string
  player: number
  topics: readonly Topic[]
  overview?: boolean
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
  view: View<R, I>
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
    for (let i = 0; i < left.length; i++) if (!sameData(left[i], right[i])) return false
    return true
  }
  if (Array.isArray(right)) return false
  const a = left as Record<string, unknown>,
    b = right as Record<string, unknown>
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  for (const key of keys) if (!Object.hasOwn(b, key) || !sameData(a[key], b[key])) return false
  return true
}

// Every diff operates on two already-authorized views. A concealed change can
// never be inferred from a missing raw delta, global event counter or payload.
export class OutputAdapter<State, Row extends { readonly id: number }, Info, Signal> {
  readonly #entries = new Map<string, Entry<Row, Info, Signal>>()
  #generation = 0
  #state: State
  constructor(
    state: State,
    // Ordinary projectors keep ownership of their return value. Trusted
    // detached projectors transfer freshly allocated data for us to freeze.
    private readonly project:
      | Projector<State, Row, Info, Signal>
      | { detached: Projector<State, Row, Info, Signal> },
    private readonly limit = 16,
    private readonly onError: (error: unknown) => void = () => {},
  ) {
    this.#state = state
    integer(limit, 'limit', 2, 1024)
  }

  #authorized(player: number, frame?: FrameResult, overview = false) {
    const result =
      typeof this.project === 'function'
        ? structuredClone(this.project(this.#state, player, frame, overview))
        : this.project.detached(this.#state, player, frame, overview)
    freeze(result)
    return result
  }

  register(grant: Grant, baseline?: State): ObservationPort<Row, Info, Signal> {
    check(!this.#entries.has(grant.id), 'DUPLICATE_GRANT')
    if (baseline !== undefined) {
      check(!this.#entries.size, 'BASELINE_WHILE_ACTIVE')
      this.#state = baseline
    }
    const entry: Entry<Row, Info, Signal> = {
      grant: structuredClone(grant),
      generation: ++this.#generation,
      active: true,
      view: this.#authorized(grant.player, undefined, grant.overview).view,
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
        return entry.view
      },
      entity: (id) => {
        authorize('state')
        return entry.view.rows.find((row) => row.id === id)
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
    for (const sub of e.subscriptions) sub.queued.length = 0
    e.subscriptions.clear()
    this.#entries.delete(id)
  }
  #baseline(e: Entry<Row, Info, Signal>): Notice<Row, Info, Signal> {
    return { kind: 'baseline', view: e.view, generation: e.generation }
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
    const projections = new Map<number, Projection<Row, Info, Signal>>()
    for (const entry of this.#entries.values()) {
      const player = entry.grant.player
      // Keep unrestricted output in a separate cache from the actual seat.
      const key = entry.grant.overview ? -player : player
      const { view, events } =
        projections.get(key) ?? this.#authorized(player, frame, entry.grant.overview)
      projections.set(key, { view, events })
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
      const old = new Map(previous.rows.map((row) => [row.id, row]))
      const rows: Row[] = []
      for (const row of view.rows) {
        const last = old.get(row.id)
        if (
          !last ||
          !(typeof this.project === 'function' ? canonical(row) === canonical(last) : sameData(row, last))
        )
          rows.push(row)
        old.delete(row.id)
      }
      const delta: Delta<Row, Info> = {
        kind: 'delta',
        generation: entry.generation,
        baseTick: previous.nextTick,
        nextTick: view.nextTick,
        rows,
        leftVisibility: [...old.keys()],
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
