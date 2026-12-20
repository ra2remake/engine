import { CELL, distanceSquared, position, stop } from './model.js'
import type { Actor, GameWorld, Point } from './model.js'
import { emitUnit, findExit, service, spec } from './base.js'
import { navigate } from './harvest.js'

// A slot holds one docked fighter or points at its live air actor. Only a
// replacement resets experience. Returning to reload keeps the same pilot.
export function launchWing(w: GameWorld, ship: Actor, target: Actor | undefined, at: Point) {
  const wing = spec(w, ship).airWing!
  const hangar = (service(ship).hangar ??= Array.from({ length: wing.size }, () => ({
    plane: 0,
    readyAt: 0,
    hp: w.rules.units[wing.type]!.hp,
    xp: 0,
  })))
  let launched = false
  for (const [slot, bay] of hangar.entries()) {
    if (bay.plane || bay.readyAt > w.tick) continue
    const exit = findExit(w, position(ship), wing.type, spec(w, ship), 2)
    if (!exit) break
    const plane = emitUnit(w, ship.owner, wing.type, exit)
    bay.plane = plane.id
    const s = service(plane)
    s.wing = { carrier: ship.id, slot }
    s.xp = bay.xp
    plane.parts.health.hp = bay.hp
    plane.parts.order = target
      ? { kind: 'attack', target: target.id }
      : { kind: 'bombard', destination: { x: at.x, y: at.y } }
    launched = true
  }
  return launched
}

export function updateHangar(w: GameWorld, ship: Actor) {
  const wing = spec(w, ship).airWing!
  for (const bay of service(ship).hangar!) {
    if (!bay.plane) continue
    const plane = w.get(bay.plane)
    if (!plane || plane.owner !== ship.owner) {
      bay.plane = 0
      bay.readyAt = w.tick + wing.rebuild
      bay.hp = w.rules.units[wing.type]!.hp
      bay.xp = 0
      continue
    }
    const s = service(plane)
    if (!s.wing!.returning && s.ammo && plane.parts.order.kind !== 'idle' && s.blocked < 4) continue
    s.wing!.returning = true
    if (distanceSquared(position(plane), position(ship)) > 2 * CELL * CELL) {
      navigate(plane, position(ship))
      continue
    }
    bay.plane = 0
    bay.hp = plane.parts.health.hp
    bay.xp = s.xp
    bay.readyAt = w.tick + spec(w, plane).reload
    stop(plane)
    w.remove(plane.id)
  }
}
