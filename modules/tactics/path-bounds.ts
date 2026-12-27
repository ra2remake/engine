import { CELL, DIAGONAL } from './model.js'
import type { Point, ReadRules } from './model.js'

// Lower bound for travel on the fastest possible terrain.
export function minimumCost(dx: number, dy: number, diagonal: boolean) {
  if (!diagonal) return (dx + dy) * CELL
  return Math.min(dx, dy) * DIAGONAL + Math.abs(dx - dy) * CELL
}

// On a flat grid with just two edge costs, Dijkstra's candidates from
// straight moves arrive in cost order. So do those from diagonals. Merge
// two FIFO queues instead of maintaining a heap for the reverse search.
export class UniformDistances {
  readonly #axis: Uint32Array
  readonly #corner: Uint32Array
  #probe?: Float64Array
  constructor(size: number) {
    this.#axis = new Uint32Array(size)
    this.#corner = new Uint32Array(size)
  }
  // A formation needs the whole field. A single mover can stop when its
  // distance is final. Limit this speculative work on large open maps.
  measure(
    stride: number,
    goals: readonly { key: number }[],
    diagonal: boolean,
    open: (key: number) => boolean,
    start?: number,
    forward?: { stamp: number; distances: Float64Array; visited: Uint32Array },
  ) {
    let limit = Infinity
    const originX = (start ?? 0) % stride,
      originY = Math.floor((start ?? 0) / stride)
    const axis = this.#axis,
      corner = this.#corner
    const cost =
      start === undefined
        ? new Float64Array(axis.length)
        : (this.#probe ??= new Float64Array(axis.length)).fill(0)
    let a = 0,
      end = 0,
      d = 0,
      tail = 0
    for (const goal of goals) {
      cost[goal.key] = 1
      axis[end++] = goal.key
    }
    // Zero means unseen. A tentative diagonal is stored negated. Only
    // a shorter straight step can replace it, and a straight arrival
    // can never be improved. Each cell enters each queue at most once.
    function straight(key: number, value: number) {
      const old = cost[key]!
      // An earlier arrival at either side can reach the diagonal cell
      // with a straight step at no greater cost.
      if (old > 0) return old > value - CELL
      if (old < 0 && -old <= value) return true
      if (!old && !open(key)) return false
      cost[key] = value
      axis[end++] = key
      return true
    }
    function cross(key: number, value: number) {
      if (cost[key] || !open(key)) return
      cost[key] = -value
      corner[tail++] = key
    }
    while (a < end || d < tail) {
      while (d < tail && cost[corner[d]!]! > 0) d++
      if (a === end && d === tail) break
      const key =
        d === tail || (a < end && cost[axis[a]!]! <= -cost[corner[d]!]!) ? axis[a++]! : corner[d++]!
      const current = Math.abs(cost[key]!)
      cost[key] = current
      if (key === start) break
      if (start !== undefined && a + d > 49152) return
      // A forward visit supplies a legal prefix. This suffix completes
      // a route, so a longer optimistic total cannot lie on any best route.
      if (forward && start !== undefined && forward.visited[key] === forward.stamp)
        limit = Math.min(limit, current + forward.distances[key]!)
      if (limit < Infinity) {
        const dx = Math.abs((key % stride) - originX)
        const dy = Math.abs(Math.floor(key / stride) - originY)
        if (current + minimumCost(dx, dy, diagonal) > limit) {
          continue
        }
      }
      const next = current + CELL
      const left = straight(key - 1, next),
        right = straight(key + 1, next)
      const up = straight(key - stride, next),
        down = straight(key + stride, next)
      if (diagonal) {
        const across = current + DIAGONAL
        if (left && up) cross(key - 1 - stride, across)
        if (right && up) cross(key + 1 - stride, across)
        if (left && down) cross(key - 1 + stride, across)
        if (right && down) cross(key + 1 + stride, across)
      }
    }
    return cost
  }
}

// Every path must touch an opening on each intervening row or column.
// Ignore all obstacles except one long blocked interval. Costs to its
// closest possible opening from either side give two lower bounds.
export function crossingBound(
  map: Pick<ReadRules['map'], 'width' | 'height' | 'diagonal'>,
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
  map: Pick<ReadRules['map'], 'width' | 'height'>,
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
