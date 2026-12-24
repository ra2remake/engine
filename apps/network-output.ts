import { check, freeze } from '../packages/contracts/data.js'
import {
  sameData,
  type Delta,
  type Notice,
  type ObservationPort,
  type View,
} from '../packages/output/index.js'
import type { Row, Info, Signal } from '../modules/tactics/observation.js'
import { lanes, type House } from '../modules/tactics/strategy.js'
import { changedAmounts } from '../modules/tactics/survey.js'
import type { BridgeChange, Edit, Frame, MotionChange, RowChange } from './network.js'

// Both lists are usually in cell order. An out-of-order mod list is also
// safe: the cursors only skip values proven equal, or send them explicitly.
function edits<T>(before: T[], after: T[], compare: (a: T, b: T) => number) {
  if (after.length < 12) return
  const result: Edit<T>[] = []
  let a = 0,
    b = 0,
    cost = 0,
    span: Edit<T> | undefined
  while (a < before.length || b < after.length) {
    const order = a === before.length ? 1 : b === after.length ? -1 : compare(before[a]!, after[b]!)
    if (!Number.isFinite(order)) return
    if (order === 0 && sameData(before[a], after[b])) {
      // A boundary shift usually leaves long runs of identical cells.
      // Skip those without another comparison or field-by-field walk.
      do {
        a++
        b++
      } while (a < before.length && b < after.length && before[a] === after[b])
      span = undefined
      continue
    }
    if (!span) {
      result.push((span = [a, 0]))
      cost += 3
    }
    if (order <= 0) {
      span[1]++
      a++
    }
    if (order >= 0) {
      span.push(after[b++]!)
      cost++
    }
    // Fall back to a full list on reveals, resets and dense updates.
    if (cost >= after.length) return
  }
  return result
}

// A queue can contain 999 jobs. Progress at its head should not
// resend all the waiting jobs. Compare both ends so mid-queue edits,
// deliveries and changes on other lanes retain their exact order too.
function queueEdits(before: House['queues'], after: House['queues']) {
  if (!lanes.some((lane) => after[lane].length >= 12)) return
  const result: NonNullable<Frame['queueEdits']> = {}
  for (const lane of lanes) {
    const a = before[lane],
      b = after[lane]
    let left = 0,
      end = a.length,
      stop = b.length
    while (left < end && left < stop && sameData(a[left], b[left])) left++
    if (left === end && left === stop) continue
    while (end > left && stop > left && sameData(a[end - 1], b[stop - 1])) {
      end--
      stop--
    }
    result[lane] = [left, end - left, ...b.slice(left, stop)]
  }
  return result
}

function applyEdits<T>(before: T[], spans: Edit<T>[]) {
  // Validate against the unmodified list and allocate the exact final
  // length. A few changed cells can otherwise grow an entire sight list.
  let size = before.length
  let cursor = 0
  for (const span of spans) {
    check(Array.isArray(span) && span.length >= 2, 'INVALID_EDIT')
    const [at, remove] = span
    check(
      Number.isSafeInteger(at) &&
        Number.isSafeInteger(remove) &&
        at >= cursor &&
        remove >= 0 &&
        at + remove <= before.length,
      'INVALID_EDIT',
    )
    size += span.length - 2 - remove
    cursor = at + remove
  }
  const after = new Array<T>(size)
  let index = 0
  cursor = 0
  for (const span of spans) {
    const [at, remove] = span
    while (cursor < at) after[index++] = before[cursor++]!
    cursor += remove
    for (let i = 2; i < span.length; i++) {
      const value = span[i] as T
      if (value !== null && typeof value === 'object') freeze(value)
      after[index++] = value
    }
  }
  while (cursor < before.length) after[index++] = before[cursor++]!
  // Unchanged elements came from the previous immutable observation.
  Object.freeze(after)
  return after
}

// Most moving rows change only their pose. Replace whole rows if optional
// keys vanish (including losing ownership). Orders and missions are always
// replaced atomically; their discriminated variants must never be merged.
function changedKeys(
  before: object,
  after: object,
  level: 'row' | 'own' | 'leaf',
): Record<string, unknown> | undefined {
  const a = before as Record<string, unknown>,
    b = after as Record<string, unknown>
  for (const key in a) if (!Object.hasOwn(b, key)) return
  const patch: Record<string, unknown> = {}
  for (const key in b) {
    const old = a[key],
      next = b[key]
    if (old === next) continue
    if (next === undefined) return
    if (
      (level === 'row' && (key === 'own' || key === 'combat')) ||
      (level === 'own' && key === 'status')
    ) {
      if (!old || !next) return
      const change = changedKeys(old, next, key === 'own' ? 'own' : 'leaf')
      if (!change) return
      if (Object.keys(change).length) patch[key] = change
    } else if (!sameData(old, next)) patch[key] = next
  }
  return patch
}

// Repeated speeds and offsets compress well as small differences. Keep
// the general form for underpasses, extra keys and mod-specific values.
function rowChange(before: Row, keys: Record<string, unknown>): RowChange | MotionChange {
  const combat = keys.combat as RowChange['combat']
  if (combat && before.combat && Object.keys(keys).length === 1) {
    const { travel, offset } = combat
    const moved = travel !== undefined
    if (
      Object.keys(combat).length === Number(moved) + Number(!!offset) &&
      (!moved || (Number.isSafeInteger(travel) && Number.isSafeInteger(before.combat.travel))) &&
      (!offset ||
        (Number.isSafeInteger(offset.x) &&
          Number.isSafeInteger(offset.y) &&
          Number.isSafeInteger(before.combat.offset?.x ?? 0) &&
          Number.isSafeInteger(before.combat.offset?.y ?? 0) &&
          Object.keys(offset).length === 2))
    ) {
      const step = moved ? travel - before.combat.travel : 0
      if (Number.isSafeInteger(step)) {
        if (offset) {
          const x = offset.x - (before.combat.offset?.x ?? 0)
          const y = offset.y - (before.combat.offset?.y ?? 0)
          if (Number.isSafeInteger(x) && Number.isSafeInteger(y))
            return moved ? [before.id, x, y, step] : [before.id, x, y]
        } else if (moved) return [before.id, step]
      }
    }
  }
  return { id: before.id, ...keys }
}

function moveRow(before: Row | undefined, change: MotionChange): Row {
  check(before?.combat, 'MISSING_COMBAT')
  check(change.length >= 2 && change.length <= 4 && change.every(Number.isSafeInteger), 'INVALID_MOTION')
  const combat = { ...before.combat }
  if (change.length !== 3) {
    combat.travel += change.length === 2 ? change[1] : change[3]
    check(Number.isSafeInteger(combat.travel), 'INVALID_MOTION')
  }
  if (change.length !== 2) {
    const x = (combat.offset?.x ?? 0) + change[1]
    const y = (combat.offset?.y ?? 0) + change[2]
    check(Number.isSafeInteger(x) && Number.isSafeInteger(y), 'INVALID_MOTION')
    combat.offset = { x, y }
  }
  return { ...before, combat }
}

function applyChange(before: Row | undefined, change: RowChange): Row {
  check(before, 'MISSING_ROW')
  const row = { ...before, ...change } as Row
  if (change.combat) {
    check(before.combat, 'MISSING_COMBAT')
    row.combat = { ...before.combat, ...change.combat }
  }
  if (change.own) {
    check(before.own, 'MISSING_OWNER')
    row.own = { ...before.own, ...change.own } as NonNullable<Row['own']>
    if (change.own.status) {
      check(before.own.status, 'MISSING_STATUS')
      row.own.status = { ...before.own.status, ...change.own.status }
    }
  }
  return row
}

function bridgeEdits(before: Record<number, number>, after: Record<number, number>) {
  const n = Object.keys(after).length
  if (n < 8) return
  const edits: BridgeChange[] = []
  const cell = (key: string) => Number.isSafeInteger(+key) && +key >= 0 && String(+key) === key
  for (const key in before) {
    if (Object.hasOwn(after, key)) continue
    if (!cell(key) || edits.length >= n >> 1) return
    edits.push([+key, null])
  }
  for (const key in after) {
    if (before[key] === after[key]) continue
    if (!cell(key) || edits.length >= n >> 1 || !Number.isSafeInteger(after[key])) return
    edits.push([+key, after[key]!])
  }
  return edits
}

function applyBridges(before: Record<number, number>, edits: BridgeChange[]) {
  const result = { ...before }
  for (const [key, damage] of edits) {
    check(
      Number.isSafeInteger(key) && key >= 0 && (damage === null || Number.isSafeInteger(damage)),
      'INVALID_BRIDGE_EDIT',
    )
    if (damage === null) delete result[key]
    else result[key] = damage
  }
  return result
}

// Visibility and ore fields are frequently much larger than the row delta.
// Omit unchanged sections without exposing anything outside the seat projection.
type Change = RowChange | MotionChange

// Only exact pairs of immutable, already-authorized values can hit the
// cache. Neither team membership nor entity ids imply equal visibility.
// Retain at most one tick even after subscribers reconnect.
export class SharedEdits {
  private tick = -1
  private readonly masks = new Map<number[], { before: number[]; patch: Edit<number>[] | undefined }>()
  private readonly rows = new Map<Row, { before: Row; patch: Change | undefined }>()
  begin(tick: number) {
    if (this.tick !== tick) {
      this.tick = tick
      this.masks.clear()
      this.rows.clear()
    }
  }
  visible(before: number[], after: number[]) {
    if (!Object.isFrozen(before) || !Object.isFrozen(after)) return edits(before, after, (a, b) => a - b)
    const prior = this.masks.get(after)
    if (prior?.before === before) return prior.patch
    const patch = edits(before, after, (a, b) => a - b)
    if (patch) {
      for (const span of patch) Object.freeze(span)
      Object.freeze(patch)
    }
    this.masks.set(after, { before, patch })
    return patch
  }
  change(before: Row, after: Row) {
    if (before.own || after.own || !Object.isFrozen(before) || !Object.isFrozen(after))
      return diffRow(before, after)
    const prior = this.rows.get(after)
    if (prior?.before === before) return prior.patch
    const patch = diffRow(before, after)
    if (patch) freeze(patch)
    this.rows.set(after, { before, patch })
    return patch
  }
}
function diffRow(before: Row, after: Row) {
  if (before.owner !== after.owner || before.type !== after.type) return
  const keys = changedKeys(before, after, 'row')
  return keys && rowChange(before, keys)
}

export function encodeFrame(
  previous: Info,
  delta: Delta<Row, Info>,
  events: readonly Signal[],
  priorRows?: ReadonlyMap<number, Row>,
  shared?: SharedEdits,
): Frame {
  shared?.begin(delta.nextTick)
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
  if (previous.seekers && !info.seekers) patch.clearSeekers = true
  if (patch.info.visible) {
    const changes = shared
      ? shared.visible(previous.visible, patch.info.visible)
      : edits(previous.visible, patch.info.visible, (a, b) => a - b)
    if (changes) {
      patch.visibleEdits = changes
      delete patch.info.visible
    }
  }
  if (priorRows && delta.rows.length) {
    const rows: Row[] = []
    for (const row of delta.rows) {
      const old = priorRows.get(row.id)
      const change = old && (shared ? shared.change(old, row) : diffRow(old, row))
      if (change) (patch.changed ??= []).push(change)
      else rows.push(row)
    }
    patch.rows = rows
  }
  if (economy) {
    const old = previous.economy
    const amounts = changedAmounts(old?.fields, economy.fields)
    const changed = Object.entries(economy).filter(
      ([k, v]) => !(amounts && k === 'fields') && !sameData(v, old?.[k as keyof typeof economy]),
    )
    if (changed.length) patch.economy = Object.fromEntries(changed)
    if (patch.economy?.queues && old?.queues) {
      const changes = queueEdits(old.queues, patch.economy.queues)
      if (changes) {
        patch.queueEdits = changes
        delete patch.economy.queues
      }
    }
    if (amounts) patch.fieldEdits = amounts.map((i) => [i, 1, economy.fields[i]!])
    else if (patch.economy?.fields && old?.fields) {
      const changes = edits(old.fields, patch.economy.fields, (a, b) => a.y - b.y || a.x - b.x)
      if (changes) {
        patch.fieldEdits = changes
        delete patch.economy.fields
      }
    }
    if (patch.economy?.blind && old?.blind) {
      const changes = edits(old.blind, patch.economy.blind, (a, b) => a - b)
      if (changes) {
        patch.blindEdits = changes
        delete patch.economy.blind
      }
    }
    if (patch.economy?.bridgeDamage && old?.bridgeDamage) {
      const changes = bridgeEdits(old.bridgeDamage, patch.economy.bridgeDamage)
      if (changes) {
        patch.bridgeEdits = changes
        delete patch.economy.bridgeDamage
      }
    }
    if (patch.economy && !Object.keys(patch.economy).length) delete patch.economy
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
    let economy = this.#view.info.economy!
    if (
      frame.economy ||
      frame.removed ||
      frame.queueEdits ||
      frame.fieldEdits ||
      frame.blindEdits ||
      frame.bridgeEdits
    ) {
      economy = { ...economy, ...frame.economy }
      for (const key of frame.removed ?? []) Reflect.deleteProperty(economy, key)
      if (frame.queueEdits) {
        const queues = (economy.queues = { ...economy.queues })
        for (const lane of lanes) {
          const edit = frame.queueEdits[lane]
          if (edit) queues[lane] = applyEdits(queues[lane], [edit])
        }
      }
      if (frame.fieldEdits) economy.fields = applyEdits(economy.fields, frame.fieldEdits)
      if (frame.blindEdits) economy.blind = applyEdits(economy.blind, frame.blindEdits)
      if (frame.bridgeEdits) economy.bridgeDamage = applyBridges(economy.bridgeDamage, frame.bridgeEdits)
    }
    const info = { ...this.#view.info, ...frame.info, economy }
    check(info.player === this.player, 'WRONG_SEAT')
    if (frame.visibleEdits) info.visible = applyEdits(info.visible, frame.visibleEdits)
    if (frame.clearSeekers) delete info.seekers
    let updated = frame.rows
    if (frame.changed) {
      const changes = frame.changed.map((change) =>
        Array.isArray(change)
          ? moveRow(this.#rows.get(change[0]), change)
          : applyChange(this.#rows.get(change.id), change),
      )
      updated = frame.rows.length ? [...frame.rows, ...changes].sort((a, b) => a.id - b.id) : changes
    }
    for (const id of frame.left) this.#rows.delete(id)
    let inserted = false
    for (const row of updated) {
      if (!this.#rows.has(row.id)) inserted = true
      this.#rows.set(row.id, sealed(row))
    }
    const rows = inserted
      ? [...this.#rows.values()].sort((a, b) => a.id - b.id)
      : frame.left.length || updated.length
        ? [...this.#rows.values()]
        : this.#view.rows
    if (inserted) this.#rows = new Map(rows.map((row) => [row.id, row]))
    const delta = sealed({
      kind: 'delta' as const,
      generation: 1,
      baseTick: frame.baseTick,
      nextTick: frame.nextTick,
      rows: Object.freeze(updated),
      leftVisibility: frame.left,
      info,
    })
    // The baseline and unchanged rows were sealed when published.
    // Freeze only this delta's new data, then protect the new container.
    Object.freeze(rows)
    this.#view = Object.freeze({ nextTick: frame.nextTick, rows, info })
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
