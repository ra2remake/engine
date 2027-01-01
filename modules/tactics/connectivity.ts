import { passages, adjacent } from './layers.js'
import { CELL } from './model.js'
import type { Point, ReadRules } from './model.js'

type Zones = ReturnType<typeof labelRegions>
type Barriers = Iterable<number> & { readonly size: number }

// Static regions are independent of occupied cells. They cheaply reject an
// island on the far side of a channel before starting a dynamic A* search.
export function regions(
  tiles: readonly string[],
  terrain: ReadRules['terrain'],
  levels: readonly string[] | undefined,
  movement: string,
  diagonal: boolean,
  blocked?: Barriers,
  bases?: Readonly<Record<number, string>>,
) {
  return labelRegions(terrainIndex(tiles, terrain, levels, movement, diagonal, bases), blocked)
}

// A bounded, single-surface survey for placement and local traffic.
// Positions and obstacle tests stay in map coordinates. Do not construct
// a temporary map, a Set of its obstacles and a second copy of its rows.
export function localRegions(
  tiles: readonly string[],
  terrain: ReadRules['terrain'],
  levels: readonly string[] | undefined,
  movement: string,
  diagonal: boolean,
  from: Point,
  radius: number,
  blocked: (x: number, y: number) => boolean,
) {
  const left = Math.max(0, from.x - radius),
    top = Math.max(0, from.y - radius)
  const width = Math.min(tiles[0]!.length, from.x + radius + 1) - left
  const height = Math.min(tiles.length, from.y + radius + 1) - top
  const stride = width + 2,
    plane = stride * (height + 2)
  const zone = new Int32Array(plane)
  const alt = levels && movement !== 'air' ? new Uint8Array(plane) : null
  let flat = true
  for (let y = 0; y < height; y++) {
    const row = tiles[top + y]!,
      heights = levels?.[top + y]
    let k = (y + 1) * stride + 1
    for (let x = left; x < left + width; x++, k++) {
      if (!terrain[row[x]!]![movement] || blocked(x, top + y)) continue
      zone[k] = -1
      if (alt) {
        alt[k] = parseInt(heights![x]!, 32)
        if (alt[k]! > 1) flat = false
      }
    }
  }
  const at = fillRegions(zone, width, height, diagonal, flat ? null : alt, false, plane, stride).at
  return (p: Point) => at({ x: p.x - left, y: p.y - top })
}

// Terrain and ramps are immutable. Reapply a seat's known broken bridges
// to a private copy, without rescanning the tiles or sharing observations.
function terrainIndex(
  tiles: readonly string[],
  terrain: ReadRules['terrain'],
  levels: readonly string[] | undefined,
  movement: string,
  diagonal: boolean,
  bases?: Readonly<Record<number, string>>,
) {
  const width = tiles[0]!.length,
    stride = width + 2,
    lower = passages(tiles, levels, bases, movement, terrain),
    plane = (tiles.length + 2) * stride,
    size = plane * (lower.size ? 2 : 1)
  const cells = new Int8Array(size)
  const alt = new Uint8Array(size)
  let flat = !lower.size
  for (let y = 0; y < tiles.length; y++)
    for (let x = 0; x < width; x++) {
      const k = (y + 1) * stride + x + 1
      if (!terrain[tiles[y]![x]!]![movement]) continue
      cells[k] = -1
      if (levels && movement !== 'air') {
        alt[k] = parseInt(levels[y]![x]!, 32)
        if (alt[k]! > 1) flat = false
      }
    }
  for (const [key, value] of lower) {
    const k = plane + (Math.floor(key / width) + 1) * stride + (key % width) + 1
    alt[k - plane] = parseInt(levels![Math.floor(key / width)]![key % width]!, 32)
    cells[k] = -1
    alt[k] = parseInt(value[1]!, 32)
  }
  return {
    width,
    height: tiles.length,
    cells,
    alt: flat ? null : alt,
    diagonal,
    dual: !!lower.size,
    plane,
    stride,
  }
}

function labelRegions(map: ReturnType<typeof terrainIndex>, blocked?: Barriers) {
  const { width, height, cells, diagonal, dual, plane, stride } = map
  const zone = new Int32Array(cells)
  // Adjacent deck selection uses heights even when the destination
  // is impassable. Preserve the zero height of a removed cell.
  const alt = dual && blocked?.size ? map.alt!.slice() : map.alt
  if (blocked?.size)
    for (let cell of blocked) {
      if (!Number.isInteger(cell) || cell < 0 || cell >= width * height * (dual ? 2 : 1)) continue
      const base = cell >= width * height ? plane : 0
      if (base) cell -= width * height
      const k = base + (Math.floor(cell / width) + 1) * stride + (cell % width) + 1
      zone[k] = 0
      // Blocking the road must leave the independent sea lane beneath it.
      if (dual && (base || !cells[k + plane])) alt![k] = 0
    }
  return fillRegions(zone, width, height, diagonal, alt, dual, plane, stride)
}

function fillRegions(
  zone: Int32Array,
  width: number,
  height: number,
  diagonal: boolean,
  alt: Uint8Array | null,
  dual: boolean,
  plane: number,
  stride: number,
) {
  const size = zone.length
  const queue = new Int32Array(size)
  let id = 0
  let limit = 0
  const enter = (k: number) => {
    if (zone[k] === -1) {
      zone[k] = id
      queue[limit++] = k
    }
  }
  // Spans give consecutive reads and queue each horizontal run once.
  // Each row has room for both endpoints, even on a checkerboard.
  function span(k: number) {
    while (zone[k - 1] === -1) k--
    queue[limit++] = k
    do zone[k++] = id
    while (zone[k] === -1)
    queue[limit++] = k - 1
    return k
  }
  function scan(first: number, last: number) {
    for (let k = first; k <= last; k++) if (zone[k] === -1) k = span(k)
  }
  for (let seed = stride; seed < size - stride; seed++) {
    if (zone[seed] !== -1) continue
    id++
    // A legal diagonal requires both side cells to be open. Without
    // cliffs or a lower deck, the two axial steps are always legal too.
    if (!alt) {
      limit = 0
      span(seed)
      for (let i = 0; i < limit; i += 2) {
        const left = queue[i]!,
          right = queue[i + 1]!
        scan(left - stride, right - stride)
        scan(left + stride, right + stride)
      }
      continue
    }
    queue[0] = seed
    zone[seed] = id
    limit = 1
    for (let index = 0; index < limit; index++) {
      const k = queue[index]!
      // Most of an elevated map still consists of level stretches. If
      // all four axial steps stay on this floor, a legal diagonal can
      // also be taken in two steps through either of its required sides.
      // Keep the full layer test around ramps and under raised bridges.
      const z = alt[k]!
      if (
        k < plane &&
        z === alt[k - 1] &&
        z === alt[k + 1] &&
        z === alt[k - stride] &&
        z === alt[k + stride]
      ) {
        enter(k - 1)
        enter(k + 1)
        enter(k - stride)
        enter(k + stride)
        continue
      }
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const j = dual ? adjacent(k, dy * stride + dx, plane, alt) : k + dy * stride + dx
          if (zone[j] !== -1 || Math.abs(alt[k]! - alt[j]!) > 1) continue
          if (
            dx &&
            dy &&
            (!diagonal ||
              !zone[dual ? adjacent(k, dx, plane, alt) : k + dx] ||
              !zone[dual ? adjacent(k, dy * stride, plane, alt) : k + dy * stride])
          )
            continue
          zone[j] = id
          queue[limit++] = j
        }
    }
  }
  const at = (p: Point) =>
    p.x < 0 || p.y < 0 || p.x >= width || p.y >= height
      ? 0
      : zone[(p.under ? plane : 0) + (p.y + 1) * stride + p.x + 1]!
  const connected = (a: Point, b: Point) => {
    const origin = at(a)
    return origin > 0 && origin === at(b)
  }
  // Region numbers are local to this immutable connectivity index. Queries
  // over many destinations can resolve their common origin just once.
  return Object.assign(connected, { at })
}
// Connectivity cares about passability and height, not travel cost.
// Share static components between movement types with the same profile.
// The index belongs to one immutable map or one public briefing only.
export function staticRegions(
  tiles: readonly string[],
  terrain: ReadRules['terrain'],
  levels: readonly string[] | undefined,
  diagonal: boolean,
  bases?: Readonly<Record<number, string>>,
) {
  type Profile = { grid: ReturnType<typeof terrainIndex>; original?: Zones }
  const profiles = new Map<string, Profile>()
  const byMovement = new Map<string, Profile>()
  const types = Object.values(terrain)
  return (movement: string, blocked?: Barriers) => {
    let entry = byMovement.get(movement)
    if (!entry) {
      let key = levels && movement !== 'air' ? 'land:' : 'flat:'
      for (const row of types) key += row[movement] ? '1' : '0'
      entry = profiles.get(key)
      if (!entry) {
        entry = { grid: terrainIndex(tiles, terrain, levels, movement, diagonal, bases) }
        profiles.set(key, entry)
      }
      byMovement.set(movement, entry)
    }
    if (blocked?.size) return labelRegions(entry.grid, blocked)
    return (entry.original ??= labelRegions(entry.grid))
  }
}
const connectivity = new WeakMap<ReadRules, ReturnType<typeof staticRegions>>()
function terrainFor(rules: ReadRules) {
  let index = connectivity.get(rules)
  if (!index) {
    const { tiles, levels, diagonal } = rules.map
    index = staticRegions(tiles, rules.terrain, levels, diagonal, rules.map.match?.underDeck)
    if (Object.isFrozen(rules)) connectivity.set(rules, index)
  }
  return index
}
export function reachable(rules: ReadRules, movement: string) {
  return terrainFor(rules)(movement)
}

// Use only persistent obstructions here. A failed search must never be
// reused merely because the goal and a count of damaged cells match:
// repairs or loading a different state can change which crossing is open.
const divided = new WeakMap<ReadRules, Map<string, { cells: number[]; test: Zones }>>()
export function partition(rules: ReadRules, movement: string, closed: readonly number[]): Zones {
  if (!closed.length) return reachable(rules, movement)
  const make = () => terrainFor(rules)(movement, new Set(closed))
  if (!Object.isFrozen(rules)) return make()
  let cache = divided.get(rules)
  if (!cache) divided.set(rules, (cache = new Map()))
  const old = cache.get(movement)
  if (old && old.cells.length === closed.length && closed.every((k, i) => k === old.cells[i]))
    return old.test
  const test = make()
  cache.set(movement, { cells: [...closed], test })
  return test
}

// Disconnection of the target alone does not rule out firing from the
// other bank. Reject only if no cell in the goal circle is in our region.
// For unusual long ranges or an invalid seed let A* handle the query.
export function canApproach(test: Zones, from: Point, to: Point, range: number) {
  if (test(from, to) || !test(from, from)) return true
  const radius = Math.floor(range / CELL)
  if (radius > 16) return true
  for (let dy = -radius; dy <= radius; dy++)
    for (let dx = -radius; dx <= radius; dx++) {
      if (
        (dx * dx + dy * dy) * CELL * CELL <= range * range &&
        test(from, { x: to.x + dx, y: to.y + dy })
      )
        return true
    }
  return false
}
