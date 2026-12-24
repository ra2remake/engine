import type { GameWorld, Point } from './model.js'
import { cellKey } from './path.js'

const size = 8
interface Patch {
  x: number
  y: number
  keys: number[]
}

// Only simulation-owned tables are tracked. Snapshots and restored matches
// start with no cache. Geometry survives amount changes, while a new or
// exhausted cell invalidates the buckets for the next search.
interface Table {
  search?: DepositSearch
  revision: object
  surveyed?: object
  changed: Set<number>
}
const tables = new WeakMap<object, Table>()
export const depositRevision = (fields: object) => tables.get(fields)?.revision
// Only an observer that has exactly the previous survey may use this
// patch. A new observer, restored table or growth pass needs a full read.
export function changedDeposits(fields: object, previous?: object) {
  const entry = tables.get(fields)
  if (!entry) return
  const changes = previous && previous === entry.surveyed ? entry.changed : undefined
  entry.changed = new Set()
  entry.surveyed = entry.revision
  return changes
}
export function depositsChanged(fields: object, key?: number) {
  if (key === undefined) {
    tables.delete(fields)
    return
  }
  const entry = tables.get(fields)
  if (!entry) return
  if (!Object.hasOwn(fields, key)) delete entry.search
  if (entry.surveyed) entry.changed.add(key)
  entry.revision = {}
}

// Depletion can remove cells during a search. Always look up the live
// deposit at the key, never a cached amount or an old field object.
export class DepositSearch {
  #patches?: Patch[]
  constructor(
    private readonly width: number,
    private readonly fields: Readonly<Record<number, Point>>,
  ) {}
  static forPhase(w: GameWorld) {
    const fields = w.globals.economy!.deposits
    let entry = tables.get(fields)
    if (!entry) {
      entry = { revision: {}, changed: new Set() }
      tables.set(fields, entry)
    }
    return (entry.search ??= new DepositSearch(w.rules.map.width, fields))
  }
  #group() {
    const width = this.width
    const groups = new Map<number, Patch>()
    for (const f of Object.values(this.fields)) {
      const x = f.x - (f.x % size),
        y = f.y - (f.y % size),
        index = y * width + x
      let group = groups.get(index)
      if (!group) groups.set(index, (group = { x, y, keys: [] }))
      group.keys.push(cellKey(width, f))
    }
    return [...groups.values()]
  }
  // Bounds are squared distances in cells. A tie can change the winner.
  visit(at: Point, limit: () => number, consider: (key: number) => void) {
    const patches = (this.#patches ??= this.#group())
    const maximum = limit()
    const order: { keys: number[]; bound: number }[] = []
    for (const { x, y, keys } of patches) {
      const dx = Math.max(0, x - at.x, at.x - x - size + 1)
      const dy = Math.max(0, y - at.y, at.y - y - size + 1)
      const bound = dx * dx + dy * dy
      if (bound <= maximum) order.push({ keys, bound })
    }
    order.sort((a, b) => a.bound - b.bound)
    for (const patch of order) {
      if (patch.bound > limit()) break
      for (const key of patch.keys) consider(key)
    }
  }
  // Keep at most the first n free fields, by distance and then cell ID.
  nearest(at: Point, occupied: ReadonlySet<number>, n: number) {
    if (n < 1) return []
    const fields = this.fields
    const best: { key: number; distance: number }[] = []
    const limit = () => (best.length < n ? Infinity : best[n - 1]!.distance)
    this.visit(at, limit, (key) => {
      const f = fields[key]
      if (!f || occupied.has(key)) return
      const distance = (f.x - at.x) ** 2 + (f.y - at.y) ** 2
      if (distance > limit()) return
      let lo = 0,
        hi = best.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1,
          item = best[mid]!
        if (item.distance < distance || (item.distance === distance && item.key < key)) lo = mid + 1
        else hi = mid
      }
      if (lo === n) return
      best.splice(lo, 0, { key, distance })
      if (best.length > n) best.pop()
    })
    return best.map((item) => fields[item.key]!)
  }
}
