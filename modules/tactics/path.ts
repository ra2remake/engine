import { passages, adjacent, routePoint } from './layers.js'
import { CELL, DIAGONAL, inside } from './model.js'
import type { Point, ReadRules } from './model.js'
import { destinations, ApproachBound, minimumCost, crossingBound } from './path-bounds.js'

export { regions, staticRegions, reachable, partition, canApproach } from './connectivity.js'

export interface Obstacles extends Iterable<number> {
  has(key: number): boolean
  /** A doorway permits a diagonal past a blocked corner, never a stop on it. */
  permitCorner?(key: number): boolean
}

interface Node {
  key: number
  f: number
  h: number
}
function precedes(a: Node, b: Node) {
  return a.f < b.f || (a.f === b.f && (a.h < b.h || (a.h === b.h && a.key < b.key)))
}
// One heap slot per open cell. Decrease-key replaces the previous entry
// instead of leaving stale paths in the queue. Reuse slots across queries.
class Frontier {
  readonly #items: Node[] = []
  readonly #slot: Int32Array
  length = 0
  constructor(size: number) {
    this.#slot = new Int32Array(size)
  }
  push(key: number, g: number, h: number, seen: boolean) {
    const items = this.#items,
      slot = this.#slot
    let i = seen ? slot[key]! : -1
    if (i < 0) i = this.length++
    const node = items[i] ?? { key: 0, f: 0, h: 0 }
    node.key = key
    node.f = g + h
    node.h = h
    while (i > 0) {
      const parent = (i - 1) >> 1
      const above = items[parent]!
      if (!precedes(node, above)) break
      items[i] = above
      slot[above.key] = i
      i = parent
    }
    slot[key] = i
    items[i] = node
  }
  pop() {
    const items = this.#items,
      slot = this.#slot
    const root = items[0]!,
      tail = items[--this.length]!
    slot[root.key] = -1
    items[this.length] = root
    if (this.length) {
      let i = 0
      while (i * 2 + 1 < this.length) {
        let child = i * 2 + 1
        if (child + 1 < this.length && precedes(items[child + 1]!, items[child]!)) child++
        const below = items[child]!
        if (!precedes(below, tail)) break
        items[i] = below
        slot[below.key] = i
        i = child
      }
      items[i] = tail
      slot[tail.key] = i
    }
    return root.key
  }
}

export const cellKey = (width: number, p: Point) => p.y * width + p.x
function cost(length: number, percent: number) {
  return Math.ceil((length * 100) / percent)
}
export function stepCost(from: Point, to: Point, percent: number, freeStride = false) {
  // Walk and hover locomotors use terrain for route choice and
  // passability. Clear cells still give the full stride even with
  // Amphibious=80% for Tanya and Hover=50% for a Robot Tank.
  return cost(from.x === to.x || from.y === to.y ? CELL : DIAGONAL, freeStride && percent ? 100 : percent)
}

// One optional reverse flood per movement grid. A closed region is only a
// negative proof, never a route. The precise boundary must still be closed.
interface Pocket {
  zone: Uint8Array
  boundary: number[]
}

// The padded impassable ring makes each expansion a few direct array reads.
// Indices still increase in row-major order, preserving the tie-break rule.
// All search state is scratch data. None is consulted before initialization.
function grid(rules: ReadRules, movement: string) {
  const { width, height, tiles } = rules.map
  const stride = width + 2,
    lower = passages(tiles, rules.map.levels, rules.map.match?.underDeck, movement, rules.terrain),
    plane = stride * (height + 2),
    size = plane * (lower.size ? 2 : 1)
  const levels = rules.map.levels && movement !== 'air' ? new Uint8Array(size) : null
  let flat = true
  const straight = new Uint32Array(size),
    diagonal = new Uint32Array(size)
  const costs: Record<string, { straight: number; diagonal: number }> = {}
  for (const [tile, speeds] of Object.entries(rules.terrain)) {
    const percent = speeds[movement]
    if (percent) costs[tile] = { straight: cost(CELL, percent), diagonal: cost(DIAGONAL, percent) }
  }
  for (let y = 0; y < height; y++) {
    const line = tiles[y]!,
      elevation = rules.map.levels?.[y],
      offset = (y + 1) * stride + 1
    for (let x = 0; x < width; x++) {
      const step = costs[line[x]!]
      if (!step) continue
      const key = offset + x
      if (levels) levels[key] = parseInt(elevation![x]!, 32)
      if (levels?.[key]) flat = false
      straight[key] = step.straight
      diagonal[key] = step.diagonal
    }
  }
  for (const [key, value] of lower) {
    const k = plane + (Math.floor(key / width) + 1) * stride + (key % width) + 1,
      step = costs[value[0]!]!
    levels![k] = parseInt(value[1]!, 32)
    straight[k] = step.straight
    diagonal[k] = step.diagonal
  }
  const index = (p: Point) => (p.under ? plane : 0) + (p.y + 1) * stride + p.x + 1
  const cell = (k: number) =>
    (k >= plane ? height * width : 0) + (Math.floor((k % plane) / stride) - 1) * width + (k % stride) - 1
  return {
    index,
    cell,
    plane,
    dual: !!lower.size,
    straight,
    levels,
    diagonal,
    stride,
    prune: flat && rules.map.diagonal,
    stamp: 0,
    queue: new Frontier(size),
    pocket: undefined as Pocket | undefined,
    blocked: new Uint32Array(size),
    visited: new Uint32Array(size),
    distances: new Float64Array(size),
    parents: new Int32Array(size),
  }
}
type Grid = ReturnType<typeof grid>
const grids = new WeakMap<ReadRules, Map<string, Grid>>()
function workspace(rules: ReadRules, movement: string) {
  if (!Object.isFrozen(rules)) return grid(rules, movement)
  let gridsForMap = grids.get(rules)
  if (!gridsForMap) grids.set(rules, (gridsForMap = new Map()))
  let result = gridsForMap.get(movement)
  if (!result) gridsForMap.set(movement, (result = grid(rules, movement)))
  return result
}

// Flood the same undirected movement graph as A*, pausing as soon as a
// query is answered. Finish expanding a node before pausing so the next
// query can continue from the saved queue even after an early hit.
function flood(
  { straight, stride, levels, dual, plane }: Grid,
  diagonal: boolean,
  zone: Uint8Array,
  blocked: (key: number) => boolean,
  boundary?: number[],
) {
  const queue: number[] = []
  let cursor = 0
  function seed(k: number) {
    if (!straight[k] || zone[k] || blocked(k)) return
    zone[k] = 1
    queue.push(k)
  }
  function advance(goal?: number) {
    const k = queue[cursor++]!
    const vx = goal === undefined ? 0 : (goal % stride) - (k % stride)
    const vy = goal === undefined ? 0 : Math.floor(goal / stride) - Math.floor(k / stride)
    let gain = 0,
      preferred = cursor
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const j = dual ? adjacent(k, dy * stride + dx, plane, levels!) : k + dy * stride + dx
        if (!straight[j] || zone[j]) continue
        // Include blocked corners even if a unit could not climb onto them.
        // Opening one may enable a diagonal edge between two other cells.
        if (blocked(j)) {
          zone[j] = 2
          boundary?.push(j)
          continue
        }
        if (levels && Math.abs(levels[k]! - levels[j]!) > 1) continue
        if (
          dx &&
          dy &&
          (!diagonal ||
            !straight[dual ? adjacent(k, dx, plane, levels!) : k + dx] ||
            !straight[dual ? adjacent(k, dy * stride, plane, levels!) : k + dy * stride] ||
            blocked(dual ? adjacent(k, dx, plane, levels!) : k + dx) ||
            blocked(dual ? adjacent(k, dy * stride, plane, levels!) : k + dy * stride))
        )
          continue
        zone[j] = 1
        if (goal !== undefined) {
          const closer = 2 * (vx * dx + vy * dy) - dx * dx - dy * dy
          if (closer > gain) {
            preferred = queue.length
            gain = closer
          }
        }
        queue.push(j)
      }
    // A connectivity query needs any witness. Prefer the next step that
    // approaches its target. Keep all other candidates for blocked routes.
    if (preferred !== cursor) {
      const next = queue[preferred]!
      queue[preferred] = queue[cursor]!
      queue[cursor] = next
    }
  }
  return { seed, advance, next: () => queue[cursor] }
}

// Temporary obstacles change between units. Only grow the union of
// components containing a seed, on demand, without labelling the map.
export function connectedTo(
  rules: ReadRules,
  movement: string,
  seeds: readonly Point[],
  occupied: ReadonlySet<number>,
) {
  const g = workspace(rules, movement)
  const { width, diagonal } = rules.map
  const index = g.index
  const zone = new Uint8Array(g.straight.length)
  for (const key of occupied)
    zone[
      g.dual
        ? index(routePoint(width, rules.map.height, key))
        : (Math.floor(key / width) + 1) * g.stride + (key % width) + 1
    ] = 2
  const search = flood(g, diagonal, zone, (k) => zone[k] === 2)
  for (const seed of seeds) if (inside(rules.map, seed)) search.seed(index(seed))
  return (p: Point) => {
    if (!inside(rules.map, p)) return false
    const k = index(p)
    if (!g.straight[k] || zone[k] === 2) return false
    while (!zone[k] && search.next() !== undefined) search.advance(k)
    return zone[k] === 1
  }
}

// For costly searches, grow backwards from every possible destination.
// Cutoffs affect only which proofs to attempt. An inconclusive probe
// leaves the forward search running with no limit on its final path.
const indexAfter = 128
// A probe and a possible second pass can cost more than finishing a
// small grid, in particular with moving walls on slow terrain.
const probeMinCells = 8192
const probeAfter = 768
const floodAfter = 32768
const probeBudget = 512

// Stop as soon as the reverse probe reaches an existing forward
// node. Leave the A* heap untouched so costs and tie-breaking are unchanged.
function isolated(
  g: Grid,
  targets: readonly number[],
  diagonal: boolean,
  budget: number,
  busy: (key: number) => boolean,
) {
  const { straight, stamp, visited } = g
  const { zone, boundary } = (g.pocket ??= {
    zone: new Uint8Array(straight.length),
    boundary: [],
  })
  zone.fill(0)
  boundary.length = 0
  const search = flood(g, diagonal, zone, busy, boundary)
  for (const target of targets) search.seed(target)
  for (let k = search.next(); k !== undefined; k = search.next()) {
    if (visited[k] === stamp || --budget < 0) {
      // A partial flood proves nothing.
      zone.fill(0)
      boundary.length = 0
      return false
    }
    search.advance()
  }
  return true
}

// If every step of the empty-board optimum is at full speed, no route
// can beat it. A* prefers the diagonal on ties. A wheeled or tracked
// vehicle can instead begin on the major axis when the destination
// lies closer to that heading, then turn onto the final diagonal.
function unobstructed(
  g: Grid,
  from: Point,
  to: Point,
  diagonal: boolean,
  open: (key: number) => boolean,
  axisFirst: boolean,
  cornerOpen = open,
) {
  const { straight, levels, stride } = g
  const path: Point[] = []
  let { x, y } = from
  let k = (y + 1) * stride + x + 1
  while (x !== to.x || y !== to.y) {
    let dx = Math.sign(to.x - x),
      dy = Math.sign(to.y - y)
    if (dx && dy) {
      if (diagonal) {
        if (axisFirst && Math.abs(to.x - x) !== Math.abs(to.y - y)) {
          if (Math.abs(to.x - x) > Math.abs(to.y - y)) dy = 0
          else dx = 0
        }
        if (!cornerOpen(k + dx) || !cornerOpen(k + dy * stride)) return null
      } else if (dy < 0) dx = 0
      else dy = 0
    }
    const next = k + dx + dy * stride
    if (straight[next] !== CELL || !open(next) || (levels && Math.abs(levels[next]! - levels[k]!) > 1))
      return null
    k = next
    x += dx
    y += dy
    path.push({ x, y })
  }
  return path
}

// A box enclosing the weapon radius is an admissible A* lower bound. The
// goal itself uses exact squared distance. Equal f, h resolve by cell index.
export function findPath(
  rules: ReadRules,
  from: Point,
  to: Point,
  movement: string,
  occupied: Obstacles = new Set(),
  range = 0,
  axisFirst = false,
): Point[] | null {
  const map = rules.map,
    { width } = map
  if (!inside(map, from) || !inside(map, to)) return null
  const scratch = workspace(rules, movement)
  const { straight, levels, diagonal, stride, distances, parents, blocked, visited } = scratch
  // Use a new search generation instead of copying and clearing the entire
  // map for each unit. The high bit distinguishes a cached free cell.
  if (scratch.stamp === 0x7fffffff) {
    scratch.stamp = 0
    blocked.fill(0)
    visited.fill(0)
  }
  const stamp = ++scratch.stamp
  const { dual, plane } = scratch
  const start = scratch.index(from),
    target = scratch.index(to)
  if ((from.under || to.under) && !dual) return null
  // Looking up a few neighbours is cheaper than enumerating a whole
  // city's foundations per mover. Materialize the same obstacle mask only
  // for long searches. Cache both positive and negative tests while
  // reservations stay fixed for this particular route.
  let indexed = false
  function indexObstacles() {
    for (const key of occupied)
      blocked[
        dual
          ? scratch.index(routePoint(width, map.height, key))
          : (Math.floor(key / width) + 1) * stride + (key % width) + 1
      ] = stamp
    blocked[start] = 0
    indexed = true
  }
  const free = stamp + 0x80000000
  const busy = (k: number) => {
    const mark = blocked[k]!
    if (mark === stamp) return true
    if (indexed || mark === free || k === start) return false
    const taken = occupied.has(scratch.cell(k))
    blocked[k] = taken ? stamp : free
    return taken
  }
  const open = (k: number) => !!straight[k] && !busy(k)
  // A flying unit can pass beside another plane without sharing its cell.
  // Ground corner restrictions still apply to impassable terrain. Reverse
  // reachability probes below assume both adjacent cells are unoccupied.
  const airborne = movement === 'air' && !!rules.strategy?.timing
  const relaxedCorners = airborne || !!occupied.permitCorner
  const cornerOpen = airborne
    ? (k: number) => !!straight[k]
    : occupied.permitCorner
      ? (k: number) => !!straight[k] && (!busy(k) || occupied.permitCorner!(scratch.cell(k)))
      : open
  const radius = Math.floor(range / CELL)
  // Many close combatants can try the same enclosed group of firing
  // positions. A small reverse search catches those early. Long rallies
  // usually need more expansions even on open ground, so wait until
  // the forward search has actually become expensive.
  const nearby = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)) <= 48
  // Compact explicit sets are cheap to index. Composite reservations
  // (crushing, parking, infantry) must inspect each occupied cell.
  const indexAt = range && (!(occupied instanceof Set) || occupied.size > 1024) ? 512 : indexAfter
  let approach: ApproachBound | undefined
  const blockedGoal = !open(target)
  if (blockedGoal && !range) return null
  if (!dual && range && (radius <= 2 || (blockedGoal && radius <= 16))) {
    const cells = destinations(map, to, range, start, open, radius > 2)
    if (!cells.length) return null
    if (radius <= 2) approach = new ApproachBound(cells, map.diagonal)
  }
  const pocket = scratch.pocket
  if (
    !relaxedCorners &&
    !range &&
    straight[start] &&
    pocket?.zone[target] === 1 &&
    pocket.zone[start] !== 1 &&
    pocket.boundary.every(busy)
  )
    return null
  if (!range) {
    const path =
      !from.under &&
      !to.under &&
      Number.isInteger(to.x - from.x) &&
      Number.isInteger(to.y - from.y) &&
      unobstructed(
        scratch,
        from,
        to,
        map.diagonal,
        open,
        axisFirst,
        occupied.permitCorner ? cornerOpen : open,
      )
    if (path) return path
  }
  // The basic movement system supplies a small explicit set. Once
  // direct movement fails, marking it is cheaper than repeated lookups.
  // Larger, composite reservations remain lazy.
  if (occupied instanceof Set && occupied.size <= indexAfter) indexObstacles()
  function heuristic(x: number, y: number) {
    const dx = Math.max(0, Math.abs(to.x - x) - radius)
    const dy = Math.max(0, Math.abs(to.y - y) - radius)
    return minimumCost(dx, dy, map.diagonal)
  }
  function search(narrow: boolean): Point[] | null {
    let bound: ReturnType<typeof crossingBound>
    const queue = scratch.queue
    queue.length = 0
    visited[start] = stamp
    distances[start] = 0
    queue.push(start, 0, heuristic(from.x, from.y), false)
    let expanded = 0
    while (queue.length) {
      const key = queue.pop(),
        current = distances[key]!
      const x = (key % stride) - 1,
        y = Math.floor((key % plane) / stride) - 1
      if (
        key === target ||
        (range && ((x - to.x) ** 2 + (y - to.y) ** 2) * CELL * CELL <= range * range)
      ) {
        if (bound && current > bound.limit) break
        const path: Point[] = []
        for (let i = key; i !== start; i = parents[i]!)
          path.push(routePoint(width, map.height, scratch.cell(i)))
        // A ranged approach first chooses a reachable firing cell.
        // Respect the drive heading on an open, equally cheap route
        // to that cell. Never replace a detour or a path over a bridge.
        if (
          range &&
          axisFirst &&
          map.diagonal &&
          !dual &&
          path.length > 1 &&
          current === minimumCost(Math.abs(x - from.x), Math.abs(y - from.y), true)
        ) {
          const alternate = unobstructed(scratch, from, path[0]!, true, open, true)
          if (alternate) return alternate
        }
        return path.reverse()
      }
      expanded++
      if (expanded === indexAt && !indexed) indexObstacles()
      // A short reverse probe can prove a sealed dock, but a reachable
      // detour should not pay for flooding the opposite bank of a river.
      if (
        !relaxedCorners &&
        !dual &&
        !range &&
        straight.length > probeMinCells &&
        straight[start] &&
        (expanded === probeAfter || expanded === floodAfter)
      ) {
        const budget = expanded === probeAfter ? probeBudget : Infinity
        if (isolated(scratch, [target], map.diagonal, budget, busy)) return null
        if (narrow && expanded === probeAfter) {
          bound = crossingBound(map, from, to, open)
          if (bound === null) return null
        }
      }
      // A ring of units can leave open firing cells inside it. Reaching
      // any of the legal cells suffices, so a reverse probe must start
      // from *all* of them. Do this only after an ordinary short path has
      // failed, without changing the heap, costs or equal-cost ordering.
      if (
        !relaxedCorners &&
        !dual &&
        range &&
        radius <= 16 &&
        ((nearby && expanded === 64) || expanded === 2048) &&
        straight[start] &&
        Number.isInteger(to.x) &&
        Number.isInteger(to.y)
      ) {
        const budget = expanded === 64 ? 128 : probeBudget
        const goals = approach?.goals ?? destinations(map, to, range, start, open, false)
        if (
          !goals.length ||
          (goals.length <= budget &&
            isolated(
              scratch,
              goals.map((c) => c.key),
              map.diagonal,
              budget,
              busy,
            ))
        )
          return null
      }
      if (bound?.prune(x, y, current) || approach?.prune(x, y, current)) continue
      // On flat ground a reversal leads back to the parent or its direct
      // neighbour. The exception is a zigzag made of two diagonals. Its
      // inside corner was necessarily open, but may be slow. Only drop
      // the zigzag if entering that corner costs at most the first
      // diagonal. The second straight step is strictly cheaper.
      const delta = !relaxedCorners && scratch.prune && key !== start ? key - parents[key]! : 0
      const dyIn = delta > 1 ? 1 : delta < -1 ? -1 : 0,
        dxIn = delta - dyIn * stride
      const ix = !dyIn || straight[key - dxIn]! <= diagonal[key]! ? dxIn : 0,
        iy = !dxIn || straight[key - dyIn * stride]! <= diagonal[key]! ? dyIn : 0
      for (let dy = iy > 0 ? 0 : -1; dy <= (iy < 0 ? 0 : 1); dy++)
        for (let dx = ix > 0 ? 0 : -1; dx <= (ix < 0 ? 0 : 1); dx++) {
          if (!dx && !dy) continue
          const next = dual ? adjacent(key, dy * stride + dx, plane, levels!) : key + dy * stride + dx
          const edge = straight[next]!
          if (!edge || (levels && Math.abs(levels[key]! - levels[next]!) > 1)) continue
          const crossing = dx !== 0 && dy !== 0
          const g = current + (crossing ? diagonal[next]! : edge)
          const seen = visited[next] === stamp
          if (seen && g >= distances[next]!) continue
          if (!seen && busy(next)) continue
          if (
            crossing &&
            (!map.diagonal ||
              !cornerOpen(dual ? adjacent(key, dx, plane, levels!) : key + dx) ||
              !cornerOpen(dual ? adjacent(key, dy * stride, plane, levels!) : key + dy * stride))
          )
            continue
          visited[next] = stamp
          parents[next] = key
          distances[next] = g
          const h = heuristic(x + dx, y + dy)
          if (!h) approach?.consider(next, g)
          queue.push(next, g, h, seen)
        }
    }
    if (!bound) return null
    // The bound might be unattainable, e.g. behind a second obstacle.
    // Retry with ordinary A* and exactly the same obstacles and tie order.
    visited.fill(0)
    return search(false)
  }
  return search(true)
}
