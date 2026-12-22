import { airborne } from './displacement.js'
import { allied, CELL, distanceSquared, position } from './model.js'
import type { GameWorld, Point, Shell } from './model.js'
import { center, nearActor, spec } from './base.js'
import { effect } from './combat.js'
import type { Vicinity } from './spatial.js'

// The map scans concentric cell bands. (3,1) is in band 3 and
// (3,2) in band 4, regardless of their Euclidean distances.
export function spreadBand(x: number, y: number) {
  x = Math.abs(x)
  y = Math.abs(y)
  return Math.max(x, y) + Math.floor(Math.min(x, y) / 2)
}

// CellClass stores the head of the occupant list. A standing infantry
// stack can receive one directed ray, a multi-cell factory several.
function directed(w: GameWorld, shot: Shell, at: Point, radius: number, area: Vicinity) {
  const occupied = new Map<number, { id: number; point: Point; band: number }>()
  for (const actor of area.ordered(at, radius)) {
    if (!w.get(actor.id) || airborne(w, actor)) continue
    const p = position(actor),
      d = spec(w, actor)
    for (let y = Math.max(p.y, at.y - radius); y < Math.min(p.y + d.height, at.y + radius + 1); y++)
      for (let x = Math.max(p.x, at.x - radius); x < Math.min(p.x + d.width, at.x + radius + 1); x++) {
        const band = spreadBand(x - at.x, y - at.y)
        if (band && band <= radius)
          occupied.set(y * w.rules.map.width + x, { id: actor.id, point: { x, y }, band })
      }
  }
  // Native list 0xABD490 scans NE to NW on its first row, then
  // west to east within each row of the remaining bands.
  return [...occupied.values()]
    .filter(({ id }) => {
      const actor = w.get(id)!
      return id !== shot.source && !allied(w.rules, shot.owner, actor.owner)
    })
    .sort(
      (a, b) =>
        a.band - b.band ||
        a.point.y - b.point.y ||
        (a.band === 1 && a.point.y === at.y - 1 ? b.point.x - a.point.x : a.point.x - b.point.x),
    )
}

// Fragment origins are hit points, not the firer's muzzle. They retain the
// firing house but do not consume a unit's ROF, ammo or burst.
// Keep the entire chain in the ordinary queue for armor, shields and deaths.
export function scatter(w: GameWorld, shot: Shell, at: Point, area: () => Vicinity) {
  const arms = w.rules.strategy!.weapons
  const split = arms[shot.weapon]!.shrapnel
  if (!split) return
  const gun = w.rules.weapons[split.weapon]!,
    meta = arms[split.weapon]!
  const range = Math.floor(gun.range / CELL)
  const native = !!w.rules.strategy!.timing
  if (!range && !native) return
  const min = Math.max(CELL, meta.minimum) ** 2,
    max = gun.range ** 2
  const aim = (point: Point, target?: number) => {
    const due = w.tick + (gun.speed ? Math.ceil(Math.sqrt(distanceSquared(at, point)) / gun.speed) : 0)
    const part: Shell = {
      fragment: true,
      source: shot.source,
      owner: shot.owner,
      weapon: split.weapon,
      x: point.x,
      y: point.y,
      due,
      air: meta.air,
      ...(!native && shot.multiplier !== undefined ? { multiplier: shot.multiplier } : {}),
      ...(target ? { intended: target, ...(meta.homing || !gun.speed ? { target } : {}) } : {}),
    }
    w.globals.shots.push(part)
    const victim = target && native ? w.get(target) : undefined
    const dest = victim ? center(w.rules, victim) : point
    effect(
      w,
      'weapon:fragment',
      {
        ...at,
        aimX: dest.x,
        aimY: dest.y,
        due,
        source: shot.source,
        owner: shot.owner,
        weapon: split.weapon,
        ...(target ? { target } : {}),
      },
      undefined,
      area,
    )
  }
  if (native) {
    // 0x46A473..0x46A93C consumes exactly one slot per occupied
    // hostile cell. Residual shots roll X and Y independently in
    // [-2,2]. Neither the centre nor repeated rolls are rejected.
    let remaining = split.count
    for (const { point, id } of directed(w, shot, at, range, area())) {
      aim(point, id)
      if (!--remaining) return
    }
    const map = w.rules.map
    while (remaining--) {
      const x = at.x + w.random.below('fragment:x', 5) - 2
      const y = at.y + w.random.below('fragment:y', 5) - 2
      if (map.tiles[y]?.[x]) aim({ x, y })
    }
    return
  }
  const candidates: { id: number; point: Point; distance: number }[] = []
  for (const e of area().near(at, range)) {
    if (
      !w.get(e.id) ||
      e.id === shot.target ||
      e.id === shot.source ||
      !e.owner ||
      allied(w.rules, e.owner, shot.owner)
    )
      continue
    const unit = w.rules.units[e.type]!
    if (airborne(w, e) !== meta.air || !gun.verses[unit.armor]) continue
    const point = nearActor(w, at, e),
      distance = distanceSquared(at, point)
    if (distance >= min && distance <= max) candidates.push({ id: e.id, point, distance })
  }
  // Double units avoid fractional counters. A directed split costs 1.5,
  // a residual ray toward the ground costs one.
  let budget = split.count * 2
  const tiles = new Set<number>(),
    map = w.rules.map
  for (const { point, id } of candidates.sort((a, b) => a.distance - b.distance || a.id - b.id)) {
    if (budget < 2) break
    aim(point, id)
    tiles.add(point.x + point.y * map.width)
    budget -= 3
  }
  for (let attempts = split.count * 12; budget >= 2 && attempts > 0; attempts--) {
    const x = at.x + w.random.below('fragment:x', 2 * range + 1) - range
    const y = at.y + w.random.below('fragment:y', 2 * range + 1) - range
    const tile = x + y * map.width
    if (!map.tiles[y]?.[x] || tiles.has(tile)) continue
    const distance = distanceSquared(at, { x, y })
    if (distance < min || distance > max) continue
    tiles.add(tile)
    aim({ x, y })
    budget -= 2
  }
}
