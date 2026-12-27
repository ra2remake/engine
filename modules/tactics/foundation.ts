import type { Point, ReadRules } from './model.js'
import type { Product, Lane } from './strategy.js'

export type Size = Pick<Product, 'width' | 'height'>
type Foundation = Size & Pick<Product, 'adjacent'>

export function unitLane(d: { producers: readonly Lane[] }) {
  return d.producers.find((lane) => lane !== 'structure' && lane !== 'defense')
}

export function acceptsRally(d: { producers: readonly Lane[] }, tags: readonly string[]) {
  return !tags.includes('yard') && (!!unitLane(d) || tags.includes('depot') || tags.includes('cloner'))
}

// Cloning vats use a barracks exit but are not producers. They must
// never provide a build queue or contribute to the factory speed bonus.
export function infantryDoor(d: { producers: readonly Lane[]; provides: readonly string[] }) {
  return d.producers.includes('infantry') || d.provides.includes('cloner')
}

// The miner admits only its own workers through the dispatch column.
export function mineDoor(origin: Point, d: Size & Pick<Product, 'worker'>, at: Point) {
  return (
    !!d.worker &&
    d.width === 2 &&
    d.height === 2 &&
    at.x === origin.x + 1 &&
    at.y >= origin.y &&
    at.y <= origin.y + 1
  )
}

export function* footprint(at: Point, size: Size) {
  for (let y = at.y; y < at.y + size.height; y++)
    for (let x = at.x; x < at.x + size.width; x++) yield { x, y }
}

// Grid origins identify the rear tile. Even foundations put the pointer on
// the first of the two centre tiles, the same choice on screen and on click.
export function siteOrigin(cursor: Point, d: Size): Point {
  return { x: cursor.x - Math.floor((d.width - 1) / 2), y: cursor.y - Math.floor((d.height - 1) / 2) }
}
export function withinBase(at: Point, d: Foundation, anchor: Point, other: Size) {
  const dx = Math.max(0, at.x - anchor.x - other.width + 1, anchor.x - at.x - d.width + 1)
  const dy = Math.max(0, at.y - anchor.y - other.height + 1, anchor.y - at.y - d.height + 1)
  return Math.max(dx, dy) <= d.adjacent + 1
}

type Terrain = Pick<ReadRules['map'], 'tiles' | 'width'> & {
  levels: readonly string[] | undefined
  terrain: ReadRules['terrain']
}
// Construction always uses the full rectangle, even on a driveable apron.
// The caller supplies the occupied cells it is authorized to know.
export function siteClear(
  map: Terrain,
  d: Size,
  move: string,
  at: Point,
  blocked: Pick<ReadonlySet<number>, 'has'>,
  visible?: Pick<ReadonlySet<number>, 'has'>,
) {
  if (at.x < 0 || at.y < 0 || at.x + d.width > map.width || at.y + d.height > map.tiles.length)
    return false
  const z = map.levels?.[at.y]?.[at.x]
  for (let y = at.y; y < at.y + d.height; y++) {
    const row = map.tiles[y],
      levels = map.levels?.[y]
    for (let x = at.x; x < at.x + d.width; x++) {
      const k = x + y * map.width,
        cell = row?.[x]
      if (
        !cell ||
        !map.terrain[cell]?.[move] ||
        blocked.has(k) ||
        (visible && !visible.has(k)) ||
        levels?.[x] !== z
      )
        return false
    }
  }
  return true
}
// Prefer the middle of the repair platform. On a fully solid foundation
// the service slot must still be reachable from its front edge.
export function repairBay(at: Point, d: Size & Pick<Product, 'solidRows'>): Point {
  return {
    x: at.x + Math.min(d.width - 1, Math.max(d.solidRows, Math.floor(d.width / 2))),
    y: at.y + Math.floor(d.height / 2),
  }
}
export function driveable(at: Point, d: Size & Pick<Product, 'solidRows'>, cell: Point) {
  return (
    cell.x >= at.x + d.solidRows && cell.x < at.x + d.width && cell.y >= at.y && cell.y < at.y + d.height
  )
}

// A vehicle reaches the outer lip of the factory before turning. The two
// shoulders each lead to a forward lane and, on a three-wide apron, a side
// exit. Never infer a door at the back of an otherwise solid foundation.
export function rampTurns(
  origin: Point,
  box: Size & Pick<Product, 'solidRows' | 'exit'>,
  out: Point,
  door = box.exit,
) {
  const turns: { via: Point; target: Point; lateral: boolean; corners?: [Point, Point] }[] = []
  if (!door) return turns
  const { dx, dy } = door
  const inside = (p: Point) =>
    p.x >= origin.x && p.x < origin.x + box.width && p.y >= origin.y && p.y < origin.y + box.height
  for (const sign of [-1, 1]) {
    const x = dy * sign,
      y = dx * sign
    const via = { x: out.x - dx + x, y: out.y - dy + y }
    if (!driveable(origin, box, via)) continue
    const front = { x: out.x + x, y: out.y + y }
    if (!inside(front)) turns.push({ via, target: front, lateral: false })
    if (dx && dy) continue
    const side = { x: via.x + x, y: via.y + y }
    if (inside(side)) continue
    // A tank can clip the corner of a parked vehicle or building as
    // it leaves, but the terrain on both sides must support the tank.
    const back = { x: via.x - dx, y: via.y - dy }
    if (driveable(origin, box, back))
      turns.push({
        via,
        target: { x: side.x - dx, y: side.y - dy },
        lateral: true,
        corners: [side, back],
      })
    turns.push({ via, target: side, lateral: true })
    turns.push({ via, target: { x: side.x + dx, y: side.y + dy }, lateral: true, corners: [side, front] })
  }
  return turns
}
export const building = (p: Pick<Product, 'group'>) =>
  p.group === 'structure' || p.group === 'defense' || p.group === 'civilian'
export function* ring(p: Point, width = 1, height = 1, radius = 1): Generator<Point> {
  const left = p.x - radius,
    right = p.x + width - 1 + radius,
    top = p.y - radius,
    bottom = p.y + height - 1 + radius
  for (let x = left; x <= right; x++) yield { x, y: bottom }
  for (let y = bottom - 1; y > top; y--) {
    yield { x: right, y }
    yield { x: left, y }
  }
  for (let x = right; x >= left; x--) yield { x, y: top }
}

// Adjacent cells in N, E, S, W order.
export const neighbors = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const
// Used by both the simulation and the local placement preview. The latter
// only passes known obstacles and cannot authorize a placement on its own.
export function wallLine(
  p: Point,
  range: number,
  linked: (at: Point) => boolean,
  clear: (at: Point) => boolean,
) {
  const result: Point[] = []
  for (const [dx, dy] of neighbors) {
    const span: Point[] = []
    for (let length = 1; length <= range; length++) {
      const at = { x: p.x + dx * length, y: p.y + dy * length }
      if (linked(at)) {
        result.push(...span)
        break
      }
      if (!clear(at)) break
      span.push(at)
    }
  }
  return result
}
