import { check, freeze } from '../packages/contracts/data.js'
import {
  sameData,
  type Delta,
  type Notice,
  type ObservationPort,
  type View,
} from '../packages/output/index.js'
import type { Row, Info, Signal } from '../modules/tactics/observation.js'
import type { Frame } from './network.js'

// Visibility and ore fields are frequently much larger than the row delta.
// Omit unchanged sections without exposing anything outside the seat projection.
export function encodeFrame(previous: Info, delta: Delta<Row, Info>, events: readonly Signal[]): Frame {
  const { economy, ...info } = delta.info
  const patch: Frame = {
    type: 'frame',
    baseTick: delta.baseTick,
    nextTick: delta.nextTick,
    rows: delta.rows,
    left: delta.leftVisibility,
    events,
    info: Object.fromEntries(
      Object.entries(info).filter(([k, v]) => !sameData(v, previous[k as keyof Info])),
    ),
  }
  if (economy) {
    const old = previous.economy
    const changed = Object.entries(economy).filter(
      ([k, v]) => !sameData(v, old?.[k as keyof typeof economy]),
    )
    if (changed.length) patch.economy = Object.fromEntries(changed)
    const removed = Object.keys(old ?? {}).filter((k) => !Object.hasOwn(economy, k))
    if (removed.length) patch.removed = removed
  }
  return patch
}

function sealed<T>(value: T): T {
  freeze(value)
  return value
}

// Read-only stream of committed observations. A frame is applied atomically,
// never interpolated into new simulation inputs or speculatively stepped.
export class NetworkOutput {
  #view: View<Row, Info>
  #rows: Map<number, Row>
  #subscriptions = new Set<(notice: Notice<Row, Info, Signal>) => void>()
  #active = true
  readonly port: ObservationPort<Row, Info, Signal>
  constructor(
    readonly player: number,
    baseline: View<Row, Info>,
  ) {
    check(baseline.info.player === player && baseline.info.economy, 'WRONG_SEAT')
    this.#view = sealed(baseline)
    this.#rows = new Map(baseline.rows.map((r) => [r.id, r]))
    const port: ObservationPort<Row, Info, Signal> = {
      query: () => {
        check(this.#active, 'REVOKED')
        return this.#view
      },
      entity: (id) => {
        check(this.#active, 'REVOKED')
        return this.#rows.get(id)
      },
      subscribe: (topics, receive) => {
        check(this.#active, 'REVOKED')
        check(topics.length && topics.every((t) => t === 'state' || t === 'events'), 'FORBIDDEN_TOPIC')
        const notify = (note: Notice<Row, Info, Signal>) => {
          if (topics.includes(note.kind === 'events' ? 'events' : 'state')) receive(note)
        }
        this.#subscriptions.add(notify)
        notify({ kind: 'baseline', generation: 1, view: this.#view })
        return () => {
          this.#subscriptions.delete(notify)
        }
      },
    }
    this.port = Object.freeze(port)
  }
  accept(frame: Frame) {
    check(this.#active, 'REVOKED')
    check(frame.baseTick === this.#view.nextTick && frame.nextTick === frame.baseTick + 1, 'FRAME_GAP')
    const economy = { ...this.#view.info.economy!, ...frame.economy }
    for (const key of frame.removed ?? []) Reflect.deleteProperty(economy, key)
    const info = { ...this.#view.info, ...frame.info, economy }
    check(info.player === this.player, 'WRONG_SEAT')
    for (const id of frame.left) this.#rows.delete(id)
    for (const row of frame.rows) this.#rows.set(row.id, row)
    const rows =
      frame.left.length || frame.rows.length
        ? [...this.#rows.values()].sort((a, b) => a.id - b.id)
        : this.#view.rows
    this.#view = sealed({ nextTick: frame.nextTick, rows, info })
    const delta = sealed({
      kind: 'delta' as const,
      generation: 1,
      baseTick: frame.baseTick,
      nextTick: frame.nextTick,
      rows: frame.rows,
      leftVisibility: frame.left,
      info,
    })
    const events = sealed({
      kind: 'events' as const,
      generation: 1,
      nextTick: frame.nextTick,
      events: frame.events,
    })
    for (const notify of this.#subscriptions) {
      notify(delta)
      if (frame.events.length) notify(events)
    }
  }
  close() {
    this.#active = false
    this.#subscriptions.clear()
    this.#rows.clear()
  }
}
