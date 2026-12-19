import { CELL, DIAGONAL } from './model.js'
import type { Point, ReadRules } from './model.js'

// Lower bound for travel on the fastest possible terrain.
export function minimumCost(dx: number, dy: number, diagonal: boolean) {
  if (!diagonal) return (dx + dy) * CELL
  return Math.min(dx, dy) * DIAGONAL + Math.abs(dx - dy) * CELL
}

// Every path must touch an opening on each intervening row or column.
// Ignore all obstacles except one long blocked interval. Costs to its
// closest possible opening from either side give two lower bounds.
export function crossingBound(
  map: ReadRules['map'],
  from: Point,
  to: Point,
  open: (k: number) => boolean,
) {
  const vertical = Math.abs(from.x - to.x) >= Math.abs(from.y - to.y)
  const { width, height, diagonal } = map
  const stride = width + 2
  const length = vertical ? height : width
  const a = vertical ? from.x : from.y,
    b = vertical ? to.x : to.y
  const y = vertical ? from.y : from.x,
    z = vertical ? to.y : to.x
  const low = Math.min(y, z),
    high = Math.max(y, z)
  const step = vertical ? stride : 1
  const direct = minimumCost(Math.abs(a - b), high - low, diagonal)
  for (let cut = Math.min(a, b) + 1; cut < Math.max(a, b); cut++) {
    const first = stride + 1 + cut * (vertical ? 1 : stride)
    const closed = (v: number) => !open(first + v * step)
    if (!closed(low)) continue
    let top = low - 1,
      bottom = low + 1
    while (top >= 0 && closed(top)) top--
    while (bottom < length && closed(bottom)) bottom++
    if (bottom <= high) continue
    if (top < 0 && bottom === length) return null // a complete cut
    if (top < 0) top = -Infinity
    if (bottom === length) bottom = Infinity
    const distance = (u: number, v: number) =>
      minimumCost(Math.abs(u - cut), Math.max(0, Math.min(v - top, bottom - v)), diagonal)
    const start = distance(a, y),
      end = distance(b, z)
    if (start + end <= direct + 16 * CELL) continue
    // Try a little slack for manoeuvring around a bottleneck. Never
    // accept a cost above the trial limit, even if a path was found.
    const budget = start + 6 * CELL
    return {
      limit: budget + end,
      prune(x: number, y: number, travelled: number) {
        const here = vertical ? x : y
        return (here - cut) * (a - cut) > 0 && travelled + distance(here, vertical ? y : x) > budget
      },
    }
  }
  return undefined
}

interface Goal extends Point {
  key: number
}

// A box is a cheap heuristic for large circles. When only a few cells can
// actually be reached, use their exact coordinates for an extra bound.
// firstOnly suffices to reject a larger, completely blocked firing area.
export function destinations(
  map: ReadRules['map'],
  to: Point,
  range: number,
  start: number,
  open: (key: number) => boolean,
  firstOnly: boolean,
) {
  const cells: Goal[] = []
  const radius = Math.floor(range / CELL)
  for (let y = Math.max(0, to.y - radius); y <= Math.min(map.height - 1, to.y + radius); y++)
    for (let x = Math.max(0, to.x - radius); x <= Math.min(map.width - 1, to.x + radius); x++) {
      if (((x - to.x) ** 2 + (y - to.y) ** 2) * CELL * CELL > range * range) continue
      const key = (y + 1) * (map.width + 2) + x + 1
      if (key !== start && !open(key)) continue
      cells.push({ x, y, key })
      if (firstOnly) return cells
    }
  return cells
}

// Once a goal is in the queue, an equal-length path to that same cell
// cannot replace its first parent. Other goals tie on h=0, so keep a
// branch if a lower cell index could still tie. Never change heap order.
export class ApproachBound {
  #cost = Infinity
  #key = Infinity
  constructor(
    readonly goals: readonly Goal[],
    private readonly diagonal: boolean,
  ) {}
  consider(next: number, cost: number) {
    if (cost > this.#cost || (cost === this.#cost && next >= this.#key)) return
    if (!this.goals.some((g) => g.key === next)) return
    this.#key = next
    this.#cost = cost
  }
  prune(x: number, y: number, cost: number) {
    if (this.#cost === Infinity) return false
    for (const goal of this.goals) {
      const min = cost + minimumCost(Math.abs(goal.x - x), Math.abs(goal.y - y), this.diagonal)
      if (min < this.#cost || (min === this.#cost && goal.key < this.#key)) return false
    }
    return true
  }
}
