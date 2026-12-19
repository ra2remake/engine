import type { GameWorld, Point } from './model.js'
import { cellKey } from './path.js'

const size = 8
interface Patch {
  x: number
  y: number
  keys: number[]
}

// One production or harvesting phase. Growth and map events run outside
// the phase. Depletion can remove cells while searching, so look up the
// live deposit at the key, never a cached amount or an old field object.
export class DepositSearch {
  #patches?: Patch[]
  constructor(
    private readonly width: number,
    private readonly fields: Readonly<Record<number, Point>>,
  ) {}
  static forPhase(w: GameWorld) {
    return new DepositSearch(w.rules.map.width, w.globals.economy!.deposits)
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
    const order = patches.map(({ x, y, keys }) => {
      const dx = Math.max(0, x - at.x, at.x - x - size + 1)
      const dy = Math.max(0, y - at.y, at.y - y - size + 1)
      return { keys, bound: dx * dx + dy * dy }
    })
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
