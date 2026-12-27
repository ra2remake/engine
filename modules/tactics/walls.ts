import { intactObstacle, structureAt, tagged } from './base.js'
import type { Actor, Point, GameWorld } from './model.js'
import { inside } from './model.js'

export { wallLine } from './foundation.js'
export function wallAt(w: GameWorld, key: number) {
  const fixed = w.rules.map.match!.obstacles[key]
  if (fixed && tagged(w.rules, fixed, 'wall') && intactObstacle(w, key)) return fixed
  const site = structureAt(w, key)
  return site && tagged(w.rules, site.type, 'wall') ? site.type : undefined
}

// Overlay damage is a roll against Strength, not a deduction through
// the building armour table. A success advances exactly one stage. The
// last broken section has no standalone image, so an isolated wall falls
// one stage earlier. Resolve connections before removing any neighbours.
export function strikeWall(
  w: GameWorld,
  p: Point,
  power: number,
  source: number,
  damage: (site: Actor, n: number) => void,
) {
  const { map, units, strategy } = w.rules
  const id = wallAt(w, p.y * map.width + p.x)
  if (!id || !strategy!.products[id]?.wallLevels) return false
  const harm = w.globals.economy!.wallDamage
  const hits: { at: Point; key: number; site: Actor | undefined; n: number; hp: number }[] = []
  for (let y = p.y - 1; y <= p.y + 1; y++)
    for (let x = p.x - 1; x <= p.x + 1; x++) {
      if (!inside(map, { x, y })) continue
      const key = y * map.width + x
      const type = wallAt(w, key)
      const levels = type && strategy!.products[type]?.wallLevels
      if (!type || !levels) continue
      const hp = units[type]!.hp
      if (power < hp && w.random.below('weapon:wall', hp) >= power) continue
      const site = structureAt(w, key)
      const lost = site ? hp - site.parts.health.hp : (harm[key] ?? 0)
      const stage = Math.floor((lost * levels) / hp) + 1
      const connected =
        (x > 0 && wallAt(w, key - 1) === type) ||
        (x + 1 < map.width && wallAt(w, key + 1) === type) ||
        (y > 0 && wallAt(w, key - map.width) === type) ||
        (y + 1 < map.height && wallAt(w, key + map.width) === type)
      const next = stage >= levels - Number(!connected) ? hp : Math.ceil((hp * stage) / levels)
      hits.push({ at: { x, y }, key, site, n: next - lost, hp })
    }
  for (const { at, key, site, n, hp } of hits) {
    if (site) damage(site, n)
    else {
      harm[key] = (harm[key] ?? 0) + n
      if (harm[key] === hp) w.emit('wall:breach', { ...at, source })
    }
  }
  return true
}

// Fixed obstacles can number in the thousands. Store their type in the
// immutable board and only record damage in the mutable state.
export function damageObstacle(w: GameWorld, p: Point, damage: number, source: number, spread = true) {
  const { map, units } = w.rules,
    obstacles = map.match!.obstacles
  const damageByCell = w.globals.economy!.wallDamage
  function apply(q: Point, n: number, adjacent = false) {
    if (!n || !inside(map, q)) return false
    const key = q.y * map.width + q.x,
      type = obstacles[key]
    if (!type) return false
    const tree = units[type]!.tags.includes('tree')
    if (adjacent && tree) return false
    const health = units[type]!.hp,
      previous = damageByCell[key] ?? 0
    if (previous === health) return false
    const next = Math.min(health, previous + n)
    damageByCell[key] = next
    if (next === health) w.emit('wall:breach', { x: q.x, y: q.y, source })
    return !tree
  }
  if (apply(p, damage) && spread) {
    for (let y = p.y - 1; y <= p.y + 1; y++)
      for (let x = p.x - 1; x <= p.x + 1; x++)
        if (x !== p.x || y !== p.y) apply({ x, y }, Math.floor(damage / 2), true)
  }
}
