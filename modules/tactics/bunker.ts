import { CELL, facing, position } from './model.js'
import type { Actor, GameWorld, Point } from './model.js'
import { nearActor, service, spec } from './base.js'
import { trained } from './veterancy.js'

export type BunkerEntry = {
  from: { x: number; y: number }
  door: { x: number; y: number }
  start: number
  entered: number
  aligned: number
  linked: number
  heading: number
  initialHull?: number
  speed?: number
  carry?: number
  track?: number
}

// 0x458E50. A vehicle first occupies its nearest foundation cell.
// The Repair mission moves it to the middle and starts the wall
// animations on successive one-second pulses. Bonuses apply at phase 6.
export function boardBunker(w: GameWorld, vehicle: Actor, host: Actor) {
  const u = w.rules.units[vehicle.type]!,
    p = spec(w, vehicle),
    s = service(vehicle),
    b = service(host)
  const from = position(vehicle),
    door = nearActor(w, from, host)
  const dir = facing(from, door)
  const hull = s.hull ?? s.facing * 32
  const pivot = p.turnRate ? Math.floor(Math.abs(((dir * 32 - hull + 384) & 255) - 128) / p.turnRate) : 0
  const steps = p.driveSteps ?? 163
  const grade = trained(w.rules, vehicle, 'faster') ? w.rules.strategy!.veteranSpeed : 100
  const speed = Math.max(1, Math.round((u.speed * steps * s.speedBoost * grade) / (CELL * 10000)))
  // Finish the approach on the same track as an ordinary vehicle.
  const timing = w.rules.strategy!.timing!
  const pulses = Math.max(1, Math.ceil((steps + timing.driveThreshold) / speed))
  const entered = w.tick + pulses - 1 + pivot
  const carry = pulses * speed - steps
  const half = Math.ceil((timing.diagonalSteps ?? Math.round(steps * Math.SQRT2)) / 2)
  const aligned = entered + 30 + Math.max(1, Math.ceil((half - carry) / speed))
  const faceSouth = p.turnRate ? Math.floor(Math.abs(dir * 32 - 128) / p.turnRate) : 0
  const linked = entered + 75 + Math.max(0, Math.floor(faceSouth / 15)) * 15
  b.bunker = {
    linked,
    from: { ...from },
    door: { ...door },
    start: w.tick,
    entered,
    aligned,
    heading: dir,
    initialHull: hull,
    speed,
    carry,
    track: steps,
  }
  b.hull = hull
  b.facing = s.facing
  if (s.turret) b.turret = { ...s.turret }
  if (s.lastTurretShot !== undefined) b.lastTurretShot = s.lastTurretShot
  b.scanAfter = Math.max(w.tick, s.scanAfter)
  b.burst = s.burst
  b.lastTarget = 0
  host.parts.weapon = { ...vehicle.parts.weapon, fireAt: null }
}

// The vehicle's Guard pass precedes the building's last Repair pulse.
// On the transition frame the wall is shown as connected, but a range
// check already performed that frame still used the unmodified weapon.
export const bunkerBonusAt = (gate: Readonly<BunkerEntry>) => gate.linked + 1

// Pause on the outer cell for two 15-tick Repair pulses, then spend
// the remaining drive credit on a half-diagonal. The gun and sprite
// share one position, including the final short step.
export function bunkerPosition(gate: Readonly<BunkerEntry>, site: Point, now: number) {
  const { entered, aligned, door, from, track, speed, carry } = gate
  const center = { x: site.x + 0.5, y: site.y + 0.5 }
  if (now >= aligned) return center
  if (now < entered) {
    if (!speed || carry === undefined || !track) return from
    const progress = Math.max(0, track + carry - speed * (entered - now))
    const t = Math.min(253, Math.floor((progress * 256) / track)) / 256
    return { x: from.x + (door.x - from.x) * t, y: from.y + (door.y - from.y) * t }
  }
  const age = now - entered - 30
  if (age <= 0) return door
  const t = age / Math.max(1, aligned - entered - 30)
  return { x: door.x + (center.x - door.x) * t, y: door.y + (center.y - door.y) * t }
}

export function bunkerHeading(gate: Readonly<BunkerEntry>, site: Point, rate: number, now: number) {
  const { door, entered, heading } = gate
  const side = door.x === site.x ? (door.y === site.y ? 3 : 1) : door.y === site.y ? 5 : 7
  const swivel = (a: number, b: number, at: number) => {
    const delta = ((b - a + 12) % 8) - 4
    const duration = Math.floor((Math.abs(delta) * 32) / rate)
    return duration ? a + delta * Math.max(0, Math.min(1, (now - at) / duration)) : b
  }
  if (now < entered && gate.initialHull !== undefined)
    return swivel(gate.initialHull / 32, heading, gate.start)
  return now < entered + 45 ? swivel(heading, side, entered + 15) : swivel(side, 4, entered + 45)
}

export function bunkerOrigin(w: GameWorld, host: Actor) {
  return bunkerPosition(service(host).bunker!, position(host), w.tick)
}
