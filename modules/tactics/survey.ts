import type { DeepReadonly } from '../../packages/contracts/data.js'
import type { Field } from './strategy.js'
import { depositRevision, changedDeposits } from './deposits.js'
import { cellKey } from './path.js'

// Keep no history alive. Only the exact two frozen, authorized lists can
// use this hint. A copied view, a skipped frame or a reveal gets a full diff.
type Fields = readonly Field[]
const amounts = new WeakMap<Fields, { from: WeakSet<Fields>; indices: readonly number[] }>()
export function changedAmounts(before: Fields | undefined, after: Fields | undefined) {
  if (!before || !after || before === after) return
  const patch = amounts.get(after)
  return patch?.from.has(before) ? patch.indices : undefined
}

type Deposits = DeepReadonly<Record<number, Field>>
export type Survey = { all: Field[]; previous?: Field[]; changed?: ReadonlySet<number> }
// Mining and shelling can reduce or remove a field, never create one.
// Search only the old list and never insert a cell into a filtered list.
// Growth and new deposits always require a fresh visibility filter.
export function updateSurvey(
  width: number,
  before: Field[],
  deposits: Deposits,
  keys: ReadonlySet<number>,
) {
  let next: Field[] | undefined
  let indices: number[] | undefined =
    before.length >= 64 && 4 * keys.size < before.length ? [] : undefined
  for (const key of keys) {
    const list = next ?? before
    let lo = 0,
      hi = list.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (cellKey(width, list[mid]!) < key) lo = mid + 1
      else hi = mid
    }
    if (lo === list.length || cellKey(width, list[lo]!) !== key) continue
    const previous = list[lo]!
    const field = deposits[key]
    // Spread copies a packed frozen array without slice's per-element slow path.
    next ??= [...before]
    if (field) {
      next[lo] = Object.freeze({ ...field })
      if (field.kind === previous.kind && field.x === previous.x && field.y === previous.y)
        indices?.push(lo)
      else indices = undefined
    } else {
      next.splice(lo, 1)
      indices = undefined
    }
  }
  if (!next) return before
  Object.freeze(next)
  if (indices && Object.isFrozen(before)) {
    amounts.set(next, {
      from: new WeakSet([before]),
      indices: Object.freeze(indices.sort((a, b) => a - b)),
    })
  }
  return next
}
// All satellites see the same underlying mineral field. Keep one detached
// survey. Jamming is applied independently before any fields are published.
export function surveys(width: number) {
  let result: Survey | undefined
  let revision: object | undefined
  return (deposits: Deposits): Survey => {
    const current = depositRevision(deposits)
    // The overview and seat projectors can query the same revision in
    // either order. Both need the patch from the previous revision.
    if (result && current && current === revision) return result
    const last = result?.all
    const changed = changedDeposits(deposits, revision)
    revision = current
    if (last && changed && changed.size <= 64) {
      result = { all: updateSurvey(width, last, deposits, changed), previous: last, changed }
      return result
    }
    const fields = Object.values(deposits)
    const same = (field: Readonly<Field>, i: number) => {
      const old = last?.[i]
      return (
        old &&
        old.x === field.x &&
        old.y === field.y &&
        old.amount === field.amount &&
        old.kind === field.kind
      )
    }
    if (last && last.length === fields.length && fields.every(same)) {
      result = { all: last }
      return result
    }
    const next = fields.map((field, i) => (same(field, i) ? last![i]! : Object.freeze({ ...field })))
    Object.freeze(next)
    result = { all: next }
    return result
  }
}
