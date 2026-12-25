import type { Point, GameWorld } from './model.js'
import { inside } from './model.js'

export { wallLine } from './foundation.js'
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
