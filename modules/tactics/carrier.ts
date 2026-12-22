import { copyExperience } from './veterancy.js'
import { CELL, distanceSquared, position, stop } from './model.js'
import type { Actor, GameWorld, Point } from './model.js'
import { emitUnit, findExit, occupiedCells, pointKey, service, spec } from './base.js'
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
    const origin = position(ship)
    const cfg = w.rules.strategy!
    const fly = cfg.products[wing.type]?.flightTurnRate && cfg.timing?.flightLevel
    const exit =
      fly && !occupiedCells(w, 0, true).has(pointKey(w, origin))
        ? { x: origin.x, y: origin.y }
        : findExit(w, origin, wing.type, spec(w, ship), 2)
    if (!exit) break
    const plane = emitUnit(w, ship.owner, wing.type, exit)
    bay.plane = plane.id
    delete bay.rearming
    const s = service(plane)
    s.wing = { carrier: ship.id, slot }
    if (fly) {
      const bearing = (service(ship).hull ?? service(ship).facing * 32) * 256
      // The mission enters its approach after two updates. The first
      // range check waits for the configured Attack.Rate.
      const rate = cfg.timing?.attackMissionRate ?? 14
      const heading = { bearing, step: 0, remaining: 0 }
      s.wing.course = {
        x: origin.x * 256,
        y: origin.y * 256,
        ...heading,
        aim: { ...heading },
        launch: w.tick,
        throttle: 0,
        approach: w.tick + 2,
        assess: w.tick + 1 + rate,
      }
      s.flight = { height: Math.min(fly, 20), speed: 0, launch: 1 }
      s.flightHeading = s.facing = ((bearing + 4096) >>> 13) & 7
    }
    if (wing.spacing) {
      // The first fighters circle the ship until the last one launches.
      // A pilot reloading on deck participates, a destroyed plane doesn't.
      const ready = hangar
        .filter((b) => !b.plane && (b.readyAt <= w.tick || (fly && b.rearming)))
        .map((b) => b.readyAt)
        .sort((a, b) => a - b)
      if (ready.length) {
        const end = Math.min(
          w.tick + 900,
          ready.reduce((last, next) => Math.max(next, last + wing.spacing!), w.tick),
        )
        s.takeoff = { start: w.tick, climb: w.tick, end }
        const c = s.wing.course
        if (c) {
          c.approach = end + 2
          c.assess += end - w.tick
          c.rally = w.tick + 3 + (cfg.timing?.moveMissionRate ?? 14)
        }
      }
    }
    copyExperience(s, bay)
    plane.parts.health.hp = bay.hp
    plane.parts.order = target
      ? { kind: 'attack', target: target.id }
      : { kind: 'bombard', destination: { x: at.x, y: at.y } }
    launched = true
    if (wing.spacing) break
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
      copyExperience(bay, { xp: 0 })
      continue
    }
    const s = service(plane)
    const order = plane.parts.order
    // A dedicated secondary launcher (ASW) cannot keep directing its
    // aircraft after the contact leaves the parent ship's firing range.
    if (!s.wing!.returning && s.ammo && order.kind !== 'idle' && s.blocked < 4) {
      if (!wing.weapon || order.kind !== 'attack') continue
      const contact = w.get(order.target)
      if (
        contact &&
        distanceSquared(position(ship), position(contact)) <= w.rules.weapons[wing.weapon]!.range ** 2
      )
        continue
    }
    s.wing!.returning = true
    if (
      s.wing!.course
        ? !s.wing!.course!.down
        : distanceSquared(position(plane), position(ship)) > 2 * CELL * CELL
    ) {
      navigate(plane, position(ship))
      continue
    }
    bay.plane = 0
    bay.hp = plane.parts.health.hp
    copyExperience(bay, s)
    bay.readyAt = w.tick + spec(w, plane).reload
    const phase = service(ship).deckPhase
    if (s.wing!.course && phase !== undefined) {
      // Docking is noticed on the ship's next ten-frame pulse. A slot
      // completing its reload is eligible on the following pulse.
      bay.rearming = true
      bay.readyAt += ((phase - (w.tick % 10) + 10) % 10) + 10
    }
    stop(plane)
    w.remove(plane.id)
  }
}
