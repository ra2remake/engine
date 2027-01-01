import { passages, adjacent, routePoint } from './layers.js'
import { CELL, DIAGONAL, inside } from './model.js'
import type { Point, ReadRules } from './model.js'
import {
  destinations,
  ApproachBound,
  minimumCost,
  crossingBound,
  UniformDistances,
} from './path-bounds.js'

export { regions, staticRegions, reachable, partition, canApproach } from './connectivity.js'

// The bot planner can run the same search on public terrain and its
// own observations without a simulation, spawn list or hidden rules.
export type PathTerrain = {
  terrain: ReadRules['terrain']
  map: Pick<ReadRules['map'], 'width' | 'height' | 'tiles' | 'diagonal' | 'levels'> & {
    match?: Pick<NonNullable<ReadRules['map']['match']>, 'underDeck'>
  }
  strategy?: Pick<NonNullable<ReadRules['strategy']>, 'timing'>
}

export interface Obstacles extends Iterable<number> {
  has(key: number): boolean
  /** Identical reservations during one movement phase, retired at the first change. */
  readonly group?: object | undefined
  /** Avoid enumerating a large computed mask just to answer a few queries. */
  readonly preferLookup?: boolean
  /** Conservative occupied cells on the padded, single-layer path grid. */
  candidates?(): Uint32Array
  /** Cells blocked for every mover, a subset of candidates on the same grid. */
  barriers?(): Uint32Array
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
  #uniform?: UniformDistances
  length = 0
  constructor(size: number) {
    this.#slot = new Int32Array(size)
  }
  get uniform() {
    return (this.#uniform ??= new UniformDistances(this.#slot.length))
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
// One row and column of padding before the origin and two extra cells
// per preceding row. Keep the original row-major order.
export const paddedKey = (width: number, cell: number) => cell + width + 3 + 2 * Math.floor(cell / width)
function cost(length: number, percent: number) {
  return Math.ceil((length * 100) / percent)
}
export function stepCost(from: Point, to: Point, percent: number, freeStride = false) {
  // Walk and hover locomotors use terrain for route choice and
  // passability. Clear cells still give the full stride even with
  // Amphibious=80% for Tanya and Hover=50% for a Robot Tank.
  return cost(from.x === to.x || from.y === to.y ? CELL : DIAGONAL, freeStride && percent ? 100 : percent)
}

// A closed region can prove a destination unreachable only while every
// exit on its original boundary remains blocked.
interface Pocket {
  mark: number
  zone: Uint8Array
  boundary: number[]
}

interface Approach {
  target: number
  range: number
  expensive: boolean
  costs?: Float64Array
  pocket?: ReadonlySet<number>
}

// The padded impassable ring makes each expansion a few direct array reads.
// Indices still increase in row-major order, preserving the tie-break rule.
// All search state is scratch data. None is consulted before initialization.
function terrainCosts(rules: PathTerrain, movement: string) {
  const { width, height, tiles } = rules.map
  const stride = width + 2,
    lower = passages(tiles, rules.map.levels, rules.map.match?.underDeck, movement, rules.terrain),
    plane = stride * (height + 2),
    size = plane * (lower.size ? 2 : 1)
  const levels = rules.map.levels && movement !== 'air' ? new Uint8Array(size) : null
  // A single layer with heights 0 and 1 cannot contain a cliff. This
  // includes the zero height of an impassable start. Keep the full grid
  // when routing under bridges, even if the deck itself is level.
  let flat = !lower.size
  let regular = true,
    uniform = true
  const straight = new Uint32Array(size),
    diagonal = new Uint32Array(size)
  const costs: Record<string, { straight: number; diagonal: number }> = {}
  for (const [tile, speeds] of Object.entries(rules.terrain)) {
    const percent = speeds[movement]
    if (percent && percent > 100) regular = false
    if (percent) costs[tile] = { straight: cost(CELL, percent), diagonal: cost(DIAGONAL, percent) }
  }
  for (let y = 0; y < height; y++) {
    const line = tiles[y]!,
      elevation = rules.map.levels?.[y],
      offset = (y + 1) * stride + 1
    for (let x = 0; x < width; x++) {
      const step = costs[line[x]!]
      if (!step) continue
      if (step.straight !== CELL || step.diagonal !== DIAGONAL) uniform = false
      const key = offset + x
      if (levels) levels[key] = parseInt(elevation![x]!, 32)
      if (levels && levels[key]! > 1) flat = false
      straight[key] = step.straight
      diagonal[key] = step.diagonal
    }
  }
  for (const [key, value] of lower) {
    const k = plane + (Math.floor(key / width) + 1) * stride + (key % width) + 1,
      step = costs[value[0]!]!
    // A ship cannot drive on the road, but adjacent() needs its actual
    // elevation to choose the lower plane, including at sea level zero.
    levels![k - plane] = parseInt(rules.map.levels![Math.floor(key / width)]![key % width]!, 32)
    levels![k] = parseInt(value[1]!, 32)
    straight[k] = step.straight
    diagonal[k] = step.diagonal
  }
  const index = (p: Point) => (p.under ? plane : 0) + (p.y + 1) * stride + p.x + 1
  // Remove the boundary columns and the top row. Under a bridge also
  // remove the padding rows of the complete ground plane.
  const cell = (k: number) => k - 1 - 2 * Math.floor(k / stride) - (k >= plane ? 3 * width : width)
  return {
    index,
    cell,
    plane,
    dual: !!lower.size,
    straight,
    levels: flat ? null : levels,
    diagonal,
    stride,
    prune: flat && rules.map.diagonal,
    uniform: flat && uniform,
    regular,
  }
}

// Immutable map geometry is shared by the seats of one match. Negative
// proofs and approach costs refer to a seat's reservations, so those
// stay on its private grid. Never mix the movement tables of two mods.
type Costs = ReturnType<typeof terrainCosts>
const tables = new WeakMap<
  PathTerrain['map'],
  { terrain: PathTerrain['terrain']; costs: Map<string, Costs> }
>()
function grid(rules: PathTerrain, movement: string) {
  let data: Costs
  if (Object.isFrozen(rules) && Object.isFrozen(rules.map)) {
    let shared = tables.get(rules.map)
    if (!shared || shared.terrain !== rules.terrain) {
      shared = { terrain: rules.terrain, costs: new Map() }
      tables.set(rules.map, shared)
    }
    const cached = shared.costs.get(movement)
    data = cached ?? terrainCosts(rules, movement)
    if (!cached) shared.costs.set(movement, data)
  } else data = terrainCosts(rules, movement)
  return {
    ...data,
    approaches: data.regular ? new WeakMap<object, Approach>() : undefined,
    pocket: undefined as Pocket | undefined,
    probe: undefined as Pocket | undefined,
  }
}

// The map needs separate travel costs for each movement class. One
// synchronous search needs just one heap and one set of scratch arrays.
// A nested routing query from a custom obstacle test gets its own buffers.
function searchBuffers(size: number) {
  return {
    active: false,
    stamp: 0,
    queue: new Frontier(size),
    blocked: new Uint32Array(size),
    visited: new Uint32Array(size),
    distances: new Float64Array(size),
    parents: new Int32Array(size),
  }
}
type Buffers = ReturnType<typeof searchBuffers>
// Generations make scratch independent of both seat and movement type.
// A nested search still receives private space until the outer one ends.
const buffers = new WeakMap<PathTerrain['map'], Buffers>()

type Grid = ReturnType<typeof grid>
const grids = new WeakMap<PathTerrain, Map<string, Grid>>()
function workspace(rules: PathTerrain, movement: string) {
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
  mark = 1,
) {
  const queue: number[] = []
  let cursor = 0
  function seed(key: number) {
    if (!straight[key] || zone[key]! >= mark) return
    if (blocked(key)) {
      zone[key] = mark + 1
      boundary?.push(key)
    } else {
      zone[key] = mark
      queue.push(key)
    }
  }
  function advance(goal?: number) {
    const k = queue[cursor++]!
    // A legal diagonal on level ground needs both adjoining cells.
    // Two cardinal steps witness the same reachability. Keep directed
    // searches and routes across cliffs or under bridges unchanged.
    if (!levels && goal === undefined) {
      seed(k - 1)
      seed(k + 1)
      seed(k - stride)
      seed(k + stride)
      return
    }
    const vx = goal === undefined ? 0 : (goal % stride) - (k % stride)
    const vy = goal === undefined ? 0 : Math.floor(goal / stride) - Math.floor(k / stride)
    let gain = 0,
      preferred = cursor
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const j = dual ? adjacent(k, dy * stride + dx, plane, levels!) : k + dy * stride + dx
        if (!straight[j] || zone[j]! >= mark) continue
        // Include blocked corners even if a unit could not climb onto them.
        // Opening one may enable a diagonal edge between two other cells.
        if (blocked(j)) {
          zone[j] = mark + 1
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
        zone[j] = mark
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
  return { seed, advance, reached: queue, next: () => queue[cursor] }
}

// Temporary obstacles change between units. Only grow the union of
// components containing a seed, on demand, without labelling the map.
// Sets are snapshotted. A caller with a stable, expensive obstacle mask
// may supply a predicate to examine only cells visited during the query.
export function connectedTo(
  rules: ReadRules,
  movement: string,
  seeds: readonly Point[],
  occupied: Iterable<number> | ((key: number) => boolean),
) {
  const g = workspace(rules, movement)
  const { width, diagonal } = rules.map
  const index = g.index
  const zone = new Uint8Array(g.straight.length)
  if (typeof occupied !== 'function')
    for (const key of occupied)
      zone[
        g.dual
          ? index(routePoint(width, rules.map.height, key))
          : (Math.floor(key / width) + 1) * g.stride + (key % width) + 1
      ] = 2
  const blocked =
    typeof occupied === 'function' ? (k: number) => occupied(g.cell(k)) : (k: number) => zone[k] === 2
  const search = flood(g, diagonal, zone, blocked)
  for (const seed of seeds) if (inside(rules.map, seed)) search.seed(index(seed))
  return (p: Point) => {
    if (!inside(rules.map, p)) return false
    const k = index(p)
    if (!g.straight[k] || zone[k] === 2 || (!zone[k] && blocked(k))) return false
    while (!zone[k] && search.next() !== undefined) search.advance(k)
    return zone[k] === 1
  }
}

export interface LandingSearch {
  at: Point
  first: number
  last: number
}

// All legal cells at the shortest squared distance can lie on several
// different square rings. Keep the whole interval so the command still
// picks ties by distance to the mover, then by the original ring order.
class Nearest {
  distance = Infinity
  first = Infinity
  last = 0
  include(distance: number, first: number, last = first) {
    if (distance < this.distance) {
      this.distance = distance
      this.first = first
      this.last = last
    } else if (distance === this.distance) {
      this.first = Math.min(this.first, first)
      this.last = Math.max(this.last, last)
    }
  }
  visit(at: Point, x: number, y: number) {
    const dx = Math.abs(at.x - x),
      dy = Math.abs(at.y - y)
    const d = dx * dx + dy * dy
    // Ring zero is the original rejected click.
    if (d && d <= this.distance) this.include(d, Math.max(dx, dy))
  }
}

type Reservations = Iterable<number> & Partial<Pick<Obstacles, 'candidates' | 'has'>>
// Repeated impassable waypoints (e.g. a land group ordered into the
// water). On a single plane without cliffs each legal diagonal can be
// replaced by two cardinal steps. Label the components we visit once,
// then open only the current mover's cell, exactly as connectedTo does.
export function approachRegions(
  rules: ReadRules,
  movement: string,
  occupied: Reservations,
  target?: Point,
) {
  const { straight, stride, index, levels, dual, cell } = workspace(rules, movement)
  if (levels || dual) return null
  // Most formations touch very few components. Widen on fragmented maps
  // before the first positive label would wrap into a reserved value.
  let labels: Int8Array | Int32Array = new Int8Array(straight.length)
  // A formation keeps its occupation stable for the entire batch. Look
  // up only touched obstacles instead of enumerating every foundation.
  const bits = occupied.has && occupied.candidates?.()
  if (!bits) for (const key of occupied) labels[paddedKey(rules.map.width, key)] = -1
  const pending: number[] = []
  const nearest: Nearest[] = []
  let next = 0
  function available(key: number) {
    if (!straight[key] || labels[key]) return false
    if (bits && bits[key >>> 5]! & (1 << (key & 31)) && occupied.has!(cell(key))) {
      labels[key] = -1
      return false
    }
    return true
  }
  // Expand a whole horizontal run before checking the two adjacent rows.
  // Only the frontier needs storage. A large formation can have many
  // simultaneous maps, one for each set of movement permissions.
  function fill(key: number, span: Nearest) {
    let left = key,
      right = key
    labels[key] = next
    while (available(left - 1)) labels[--left] = next
    while (available(right + 1)) labels[++right] = next
    pending.push(left, right)
    if (target) {
      const x = (left % stride) - 1,
        y = Math.floor(left / stride) - 1
      // On one row only the column closest to the click can win.
      // Exclude the rejected cell itself just as in Nearest.visit.
      const closest = Math.min(x + right - left, Math.max(x, Math.round(target.x)))
      if (closest === target.x && y === target.y) {
        if (left < right) span.include(1, 1)
      } else span.visit(target, closest, y)
    }
    return right
  }
  function scan(left: number, right: number, span: Nearest) {
    for (let k = left; k <= right; k++) {
      // The first cell beyond the run already failed available().
      if (available(k)) k = fill(k, span) + 1
    }
  }
  function component(key: number) {
    if (!available(key)) return labels[key]!
    next++
    if (next === 128) labels = new Int32Array(labels)
    const span = new Nearest()
    nearest[next] = span
    fill(key, span)
    while (pending.length) {
      const right = pending.pop()!,
        left = pending.pop()!
      scan(left - stride, right - stride, span)
      scan(left + stride, right + stride, span)
    }
    return next
  }
  return (from: Point, search?: LandingSearch) => {
    if (!inside(rules.map, from)) return () => false
    const start = index(from)
    if (!straight[start]) return () => false
    const id = component(start)
    // A vehicle or a full infantry cell reserves its own origin. Removing
    // that one obstacle can connect up to four different components.
    const adjacent =
      id > 0
        ? [id]
        : [
            component(start - 1),
            component(start + 1),
            component(start - stride),
            component(start + stride),
          ]
    // A later command can have a different destination. Reuse the area
    // labels, but restrict the search only for the original click.
    if (target && search && search.at.x === target.x && search.at.y === target.y) {
      const span = new Nearest()
      span.visit(target, from.x, from.y)
      for (const area of adjacent) {
        if (area <= 0) continue
        const closest = nearest[area]!
        span.include(closest.distance, closest.first, closest.last)
      }
      search.first = span.first
      search.last = span.last
    }
    if (id > 0) return (p: Point) => inside(rules.map, p) && labels[index(p)] === id
    return (p: Point) => {
      if (!inside(rules.map, p)) return false
      const key = index(p),
        area = labels[key]!
      return key === start || (area > 0 && adjacent.includes(area))
    }
  }
}

// For costly searches, grow backwards from every possible destination.
// Cutoffs affect only which proofs to attempt. An inconclusive probe
// leaves the forward search running with no limit on its final path.
const indexAfter = 128
// A probe and a possible second pass can cost more than finishing a
// small grid, in particular with moving walls on slow terrain.
const probeMinCells = 8192
// A small first probe pays for itself on routes to sealed rally points.
// Keep the larger probe and crossing bound for longer detours.
const quickProbe = 64
const probeAfter = 768
const floodAfter = 8192
const probeBudget = 512

// Many units can need the same long detour to a rally point or firing area.
// A backwards Dijkstra gives the minimum remaining cost, not a route.
// Edge costs belong to the cell entered in the forward direction.
function approachCosts(
  g: Grid,
  queue: Frontier,
  goals: readonly { key: number }[],
  diagonal: boolean,
  open: (k: number) => boolean,
) {
  const { straight, stride, levels } = g
  if (g.uniform) return queue.uniform.measure(stride, goals, diagonal, open)!
  const costs = new Float64Array(straight.length)
  queue.length = 0
  for (const { key } of goals) {
    // Encode distance + 1, leaving 0 for unreachable cells.
    costs[key] = 1
    queue.push(key, 1, 0, false)
  }
  while (queue.length) {
    const key = queue.pop()
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue
        const prev = key + dy * stride + dx
        const crossing = dx !== 0 && dy !== 0
        const candidate = costs[key]! + (crossing ? g.diagonal[key]! : straight[key]!)
        const prior = costs[prev]!
        if (prior && prior <= candidate) continue
        if (!open(prev) || (levels && Math.abs(levels[prev]! - levels[key]!) > 1)) continue
        if (crossing && (!diagonal || !open(key + dx) || !open(key + dy * stride))) continue
        costs[prev] = candidate
        queue.push(prev, candidate, 0, !!prior)
      }
  }
  return costs
}

// Stop as soon as the reverse probe reaches an existing forward
// node. Leave the A* heap untouched so costs and tie-breaking are unchanged.
function isolated(
  g: Grid,
  { stamp, visited }: Buffers,
  targets: readonly number[],
  diagonal: boolean,
  budget: number,
  busy: (key: number) => boolean,
  shared?: Approach,
) {
  const { straight } = g
  const pocket = (g.probe ??= {
    mark: -1,
    zone: new Uint8Array(straight.length),
    boundary: [],
  })
  const { zone, boundary } = pocket
  // A small reverse probe visits a fraction of the map. Assign the
  // interior and boundary consecutive tags, so a cancelled probe needs
  // no cleanup and a full clear is needed only once per 127 searches.
  if (pocket.mark === 253) {
    zone.fill(0)
    pocket.mark = 1
  } else pocket.mark += 2
  boundary.length = 0
  const search = flood(g, diagonal, zone, busy, boundary, pocket.mark)
  for (const target of targets) search.seed(target)
  for (let k = search.next(); k !== undefined; k = search.next()) {
    const joined = visited[k] === stamp
    if (joined || --budget < 0) {
      // A meeting proves connectivity. A partial flood proves nothing.
      return joined ? false : undefined
    }
    search.advance()
  }
  // Other units with the same reservations can only enter this sealed
  // region if they start in it or open a boundary cell by standing on it.
  // Keep the last complete enclosure while a later probe runs. Reuse
  // its buffers only after another proof is ready, even if a callback
  // throws or the current search exceeds its budget.
  g.probe = g.pocket
  g.pocket = pocket
  if (shared && search.reached.length <= 2048) shared.pocket = new Set([...search.reached, ...boundary])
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
  rules: PathTerrain,
  from: Point,
  to: Point,
  movement: string,
  occupied: Obstacles = new Set(),
  range = 0,
  axisFirst = false,
  accepts?: (cell: Point) => boolean,
): Point[] | null {
  if (!inside(rules.map, from) || !inside(rules.map, to)) return null
  let work = buffers.get(rules.map)
  const cached = workspace(rules, movement)
  // An occupancy callback can start a second search on this very grid.
  // Only the terrain is safe to share while the outer probe is running.
  const scratch = work?.active
    ? { ...cached, pocket: undefined, probe: undefined, approaches: undefined }
    : cached
  const size = scratch.straight.length
  if (!work || work.active || work.visited.length < size) {
    const fresh = searchBuffers(size)
    if (!work?.active) buffers.set(rules.map, fresh)
    work = fresh
  }
  work.active = true
  try {
    return route(rules, from, to, movement, occupied, range, axisFirst, scratch, work, accepts)
  } finally {
    work.active = false
  }
}

function route(
  rules: PathTerrain,
  from: Point,
  to: Point,
  movement: string,
  occupied: Obstacles,
  range: number,
  axisFirst: boolean,
  scratch: Grid,
  work: Buffers,
  accepts?: (cell: Point) => boolean,
): Point[] | null {
  const map = rules.map,
    { width } = map
  const { straight, levels, diagonal, stride } = scratch
  const { distances, parents, blocked, visited, queue } = work
  // Use a new search generation instead of copying and clearing the entire
  // map for each unit. The high bit distinguishes a cached free cell.
  if (work.stamp === 0x7fffffff) {
    work.stamp = 0
    blocked.fill(0)
    visited.fill(0)
  }
  const stamp = ++work.stamp
  const { dual, plane } = scratch
  const start = scratch.index(from),
    target = scratch.index(to)
  if ((from.under || to.under) && !dual) return null
  // Looking up a few neighbours is cheaper than enumerating a whole
  // city's foundations per mover. Materialize the same obstacle mask only
  // for long searches. Cache both positive and negative tests while
  // reservations stay fixed for this particular route.
  let indexed = false
  let candidates: Uint32Array | undefined, barriers: Uint32Array | undefined
  function indexObstacles() {
    for (const key of occupied)
      blocked[dual ? scratch.index(routePoint(width, map.height, key)) : paddedKey(width, key)] = stamp
    blocked[start] = 0
    indexed = true
  }
  const free = stamp + 0x80000000
  const busy = (k: number) => {
    if (candidates) {
      const bit = 1 << (k & 31)
      if (!(candidates[k >>> 5]! & bit)) return false
      if (barriers && barriers[k >>> 5]! & bit) return k !== start
    }
    const mark = blocked[k]!
    if (mark === stamp) return true
    if (indexed || mark === free || k === start) return false
    const taken = occupied.has(scratch.cell(k))
    blocked[k] = taken ? stamp : free
    return taken
  }
  const open = (k: number) => !!straight[k] && !busy(k)
  // A previously sealed district can have thousands of boundary cells.
  // Use the same conservative filters as a long forward search.
  function covered(boundary: number[]) {
    if (boundary.length > indexAfter && occupied.preferLookup) {
      candidates ??= occupied.candidates?.()
      if (candidates) barriers ??= occupied.barriers?.()
    }
    return boundary.every(busy)
  }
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
  const separation = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y))
  const nearby = separation <= 48
  // Composite reservations test crushing, parking and infantry slots.
  // Use the memoized lookup for those, even on a long detour. Only
  // enumerate a plain set when the search is large compared to it.
  const indexAt =
    occupied instanceof Set
      ? Math.max(indexAfter, occupied.size >> 1)
      : occupied.preferLookup
        ? Infinity
        : range
          ? 512
          : indexAfter
  let approach: ApproachBound | undefined
  const blockedGoal = !open(target)
  if (blockedGoal && !range) return null
  // The closest cell by distance can be under a cliff. A reverse search
  // and its forward counterpart must use exactly the same firing cells.
  if (!dual && range && accepts) {
    const cells = destinations(map, to, range, start, open, false).filter(accepts)
    if (!cells.length) return null
    approach = new ApproachBound(cells, map.diagonal)
  } else if (!dual && range && (radius <= 2 || (blockedGoal && radius <= 16))) {
    const cells = destinations(map, to, range, start, open, radius > 2)
    if (!cells.length) return null
    if (radius <= 2) approach = new ApproachBound(cells, map.diagonal)
  }
  const pocket = scratch.pocket
  // Several nearby firing positions can lie inside the same sealed
  // region. Reuse a complete negative proof only if every currently
  // legal destination is in it and every exit is still blocked. The
  // current mover's own cell is open in busy(), including on a boundary.
  if (
    !relaxedCorners &&
    !dual &&
    straight[start] &&
    pocket &&
    pocket.zone[target]! >= pocket.mark &&
    pocket.zone[start] !== pocket.mark &&
    (!range
      ? pocket.zone[target] === pocket.mark
      : radius <= 4 &&
        Number.isInteger(to.x) &&
        Number.isInteger(to.y) &&
        (approach?.goals ?? destinations(map, to, range, start, open, false)).every(
          ({ key }) => pocket.zone[key] === pocket.mark,
        )) &&
    covered(pocket.boundary)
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
  let shared: Approach | undefined
  let remaining: Float64Array | undefined
  if (
    !accepts &&
    occupied.group &&
    scratch.approaches &&
    radius <= 4 &&
    !dual &&
    !relaxedCorners &&
    straight[start] &&
    Number.isInteger(to.x) &&
    Number.isInteger(to.y) &&
    ((from.x - to.x) ** 2 + (from.y - to.y) ** 2) * CELL * CELL > range * range
  ) {
    shared = scratch.approaches.get(occupied.group)
    if (!shared || shared.target !== target || shared.range !== range) {
      shared = { target, range, expensive: false }
      scratch.approaches.set(occupied.group, shared)
    } else if (shared.pocket && !shared.pocket.has(start)) return null
    else if (shared.expensive) {
      // A mover can leave its own blocked cell. This cannot shorten
      // a later diagonal using that cell as a corner: a direct axial
      // step would be cheaper. On a cliff that shortcut might be illegal.
      const taken = occupied.has(scratch.cell(start))
      if (
        !taken ||
        !levels ||
        [1, -1, stride, -stride].every(
          (d) => !straight[start + d] || Math.abs(levels[start + d]! - levels[start]!) <= 1,
        )
      ) {
        // The reverse pass traverses an entire region before any forward
        // expansions. Apply the same broad obstacle filter to that pass.
        if (!shared.costs && occupied.preferLookup) {
          candidates = occupied.candidates?.()
          if (candidates) barriers = occupied.barriers?.()
        }
        remaining = shared.costs ??= approachCosts(
          scratch,
          queue,
          approach?.goals ?? destinations(map, to, range, start, open, false),
          map.diagonal,
          (k) => (k === start ? !taken : open(k)),
        )
      }
    }
  }
  // A formation already shares an exact distance map after its first
  // expensive detour. Avoid flooding the opposite bank on the way there.
  const finalProbe = shared ? 32768 : floodAfter
  function heuristic(x: number, y: number) {
    const dx = Math.max(0, Math.abs(to.x - x) - radius)
    const dy = Math.max(0, Math.abs(to.y - y) - radius)
    return minimumCost(dx, dy, map.diagonal)
  }
  function search(narrow: boolean): Point[] | null {
    let bound: ReturnType<typeof crossingBound>
    let best = 0
    queue.length = 0
    visited[start] = stamp
    distances[start] = 0
    queue.push(start, 0, heuristic(from.x, from.y), false)
    let expanded = 0,
      connected = false
    while (queue.length) {
      const key = queue.pop(),
        current = distances[key]!
      if (best && remaining![key]! + current !== best) continue
      const x = (key % stride) - 1,
        y = Math.floor((key % plane) / stride) - 1
      if (
        (key === target ||
          (range && ((x - to.x) ** 2 + (y - to.y) ** 2) * CELL * CELL <= range * range)) &&
        (!accepts || accepts(routePoint(width, map.height, scratch.cell(key))))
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
      if (expanded === quickProbe && !dual && occupied.preferLookup && !remaining)
        candidates ??= occupied.candidates?.()
      if (expanded === probeAfter && candidates && !remaining) barriers ??= occupied.barriers?.()
      if (expanded === floodAfter && shared) shared.expensive = true
      if (expanded === indexAt && !indexed) indexObstacles()
      // A goal a few cells away can require a detour around an entire
      // base. Once A* stalls, obtain exact remaining distances on uniform
      // terrain. Keep the original heap and tie order. Even unsettled
      // cells outside the reverse search cannot improve an optimal path.
      if (
        ((expanded === 1536 && separation <= 96) || expanded === floodAfter) &&
        !remaining &&
        !bound &&
        scratch.uniform &&
        !relaxedCorners &&
        straight[start] &&
        radius <= 8 &&
        Number.isInteger(to.x) &&
        Number.isInteger(to.y)
      ) {
        const goals = approach?.goals ?? destinations(map, to, range, start, open, false)
        if (!goals.length) return null
        if (shared) shared.expensive = true
        remaining = queue.uniform.measure(stride, goals, map.diagonal, open, start, work)
        if (remaining) {
          best = remaining[start]!
          if (!best) {
            // The distance buffer is scratch space. Retain just the sealed
            // area's membership and boundary for later firing positions.
            // The probe reuses the obstacle answers from this search.
            isolated(
              scratch,
              work,
              goals.map((c) => c.key),
              map.diagonal,
              Infinity,
              busy,
              shared,
            )
            return null
          }
          if (remaining[key]! + current !== best) continue
        }
      }
      // A short reverse probe can prove a sealed dock, but a reachable
      // detour should not pay for flooding the opposite bank of a river.
      if (
        !connected &&
        !relaxedCorners &&
        !dual &&
        !range &&
        !remaining &&
        straight.length > probeMinCells &&
        straight[start] &&
        (expanded === quickProbe || expanded === probeAfter || expanded === floodAfter)
      ) {
        const budget =
          expanded === quickProbe ? quickProbe : expanded === probeAfter ? probeBudget : Infinity
        const sealed = isolated(scratch, work, [target], map.diagonal, budget, busy)
        if (sealed) return null
        connected = sealed === false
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
        !connected &&
        !relaxedCorners &&
        !dual &&
        range &&
        !remaining &&
        radius <= 16 &&
        (((nearby || shared) && expanded === 64) || expanded === 2048 || expanded === finalProbe) &&
        straight[start] &&
        Number.isInteger(to.x) &&
        Number.isInteger(to.y)
      ) {
        const budget =
          expanded === finalProbe
            ? Infinity
            : expanded === 64
              ? shared
                ? probeBudget
                : 128
              : shared
                ? 2048
                : probeBudget
        const goals = approach?.goals ?? destinations(map, to, range, start, open, false)
        if (!goals.length) return null
        if (goals.length <= budget) {
          const sealed = isolated(
            scratch,
            work,
            goals.map((c) => c.key),
            map.diagonal,
            budget,
            busy,
            shared,
          )
          if (sealed) return null
          connected = sealed === false
        }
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
          const step = crossing ? diagonal[next]! : edge
          // Keep every optimal suffix, including all equal-cost paths.
          // The original A* heap still selects the first parent on ties.
          if (
            remaining &&
            (!remaining[next] || (remaining[key] && remaining[next]! + step !== remaining[key]))
          )
            continue
          const g = current + step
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
