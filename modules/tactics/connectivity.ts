import { passages, adjacent } from './layers.js'
import { CELL } from './model.js'
import type { Point, ReadRules } from './model.js'

type Zones = ReturnType<typeof regions>

// Static regions are independent of occupied cells. They cheaply reject an
// island on the far side of a channel before starting a dynamic A* search.
export function regions(
  tiles: readonly string[],
  terrain: ReadRules['terrain'],
  levels: readonly string[] | undefined,
  movement: string,
  diagonal: boolean,
  blocked?: ReadonlySet<number>,
  bases?: Readonly<Record<number, string>>,
) {
  const width = tiles[0]!.length,
    stride = width + 2,
    lower = passages(tiles, levels, bases, movement, terrain),
    plane = (tiles.length + 2) * stride,
    size = plane * (lower.size ? 2 : 1)
  const zone = new Int32Array(size),
    alt = new Uint8Array(size),
    queue = new Int32Array(size)
  for (let y = 0; y < tiles.length; y++)
    for (let x = 0; x < width; x++) {
      const k = (y + 1) * stride + x + 1
      if (!terrain[tiles[y]![x]!]![movement] || blocked?.has(y * width + x)) continue
      zone[k] = -1
      if (levels && movement !== 'air') alt[k] = parseInt(levels[y]![x]!, 32)
    }
  for (const [key, value] of lower) {
    if (blocked?.has(key + width * tiles.length)) continue
    const k = plane + (Math.floor(key / width) + 1) * stride + (key % width) + 1
    zone[k] = -1
    alt[k] = parseInt(value[1]!, 32)
  }
  let id = 0
  for (let seed = stride; seed < size - stride; seed++) {
    if (zone[seed] !== -1) continue
    queue[0] = seed
    zone[seed] = ++id
    let limit = 1
    for (let index = 0; index < limit; index++) {
      const k = queue[index]!
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const j = lower.size ? adjacent(k, dy * stride + dx, plane, alt) : k + dy * stride + dx
          if (zone[j] !== -1 || Math.abs(alt[k]! - alt[j]!) > 1) continue
          if (
            dx &&
            dy &&
            (!diagonal ||
              !zone[lower.size ? adjacent(k, dx, plane, alt) : k + dx] ||
              !zone[lower.size ? adjacent(k, dy * stride, plane, alt) : k + dy * stride])
          )
            continue
          zone[j] = id
          queue[limit++] = j
        }
    }
  }
  const at = (p: Point) =>
    p.x < 0 || p.y < 0 || p.x >= width || p.y >= tiles.length
      ? 0
      : zone[(p.under ? plane : 0) + (p.y + 1) * stride + p.x + 1]!
  return (a: Point, b: Point) => at(a) > 0 && at(a) === at(b)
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
  const profiles = new Map<string, Zones>()
  const byMovement = new Map<string, Zones>()
  const types = Object.values(terrain)
  return (movement: string) => {
    const hit = byMovement.get(movement)
    if (hit) return hit
    let key = levels && movement !== 'air' ? 'land:' : 'flat:'
    for (const row of types) key += row[movement] ? '1' : '0'
    let test = profiles.get(key)
    if (!test) {
      test = regions(tiles, terrain, levels, movement, diagonal, undefined, bases)
      profiles.set(key, test)
    }
    byMovement.set(movement, test)
    return test
  }
}
const connectivity = new WeakMap<ReadRules, ReturnType<typeof staticRegions>>()
export function reachable(rules: ReadRules, movement: string) {
  let index = connectivity.get(rules)
  if (!index) {
    const { tiles, levels, diagonal } = rules.map
    index = staticRegions(tiles, rules.terrain, levels, diagonal, rules.map.match?.underDeck)
    if (Object.isFrozen(rules)) connectivity.set(rules, index)
  }
  return index(movement)
}

// Use only persistent obstructions here. A failed search must never be
// reused merely because the goal and a count of damaged cells match:
// repairs or loading a different state can change which crossing is open.
const divided = new WeakMap<ReadRules, Map<string, { cells: number[]; test: Zones }>>()
export function partition(rules: ReadRules, movement: string, closed: readonly number[]): Zones {
  if (!closed.length) return reachable(rules, movement)
  const { tiles, levels, diagonal } = rules.map
  const make = () =>
    regions(tiles, rules.terrain, levels, movement, diagonal, new Set(closed), rules.map.match?.underDeck)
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
