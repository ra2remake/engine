import { direction, turn, type Turn } from './angles.js'
import { center, service, spec } from './base.js'
import { weaponChoice } from './targeting.js'
import { planeMotion } from './flight.js'
import { position, same, stop, terrainSpeed, type Actor, type GameWorld, type Point } from './model.js'
import type { Occupation } from './occupation.js'
import { movePlane } from './wing-flight.js'

// Airfield aircraft retain a continuous course through an attack order,
// a recall and the approach to a reserved pad. Occupancy is only a
// cell reservation. It must not snap the fuselage to a cell centre.
export interface Fighter extends Point, Turn {
  phase: 'approach' | 'outbound' | 'return' | 'landing'
  check: number
  victim: number
  release?: number
  returningAt?: number
  entry?: Point
}

// 0x4197C0 tries sixteen directions clockwise. It retains the last
// two improvements (not necessarily the two nearest cells) and picks
// between them. This spreads a squadron across the attack run.
export function attackEntry(w: GameWorld, from: Point, aim: Point, range: number) {
  for (let r = Math.floor(range / 100) - 256; r > 256; r -= 256) {
    let best: number | undefined
    let previous: Point | undefined, current: Point | undefined
    for (let bearing = 0; bearing < 65536; bearing += 4096) {
      const offset = planeMotion(r, bearing)
      const x = aim.x * 256 + offset.x,
        y = aim.y * 256 + offset.y
      const p = { x: Math.round(x / 256), y: Math.round(y / 256) }
      if (!terrainSpeed(w.rules, 'air', p)) continue
      const distance = Math.floor(Math.hypot(x - from.x, y - from.y))
      if (best !== undefined && distance >= best) continue
      best = distance
      previous = current
      current = p
    }
    if (current) return previous && w.random.below('flight:entry', 100) >= 50 ? previous : current
  }
  return aim
}

export function attackDelay(w: GameWorld) {
  return w.rules.strategy!.timing!.attackMissionRate ?? 14
}

// 0x418432 releases a whole Burst together. The mission consumes
// one ammo pip only after the weapon's raw ROF, even on an elite jet.
// Run before pad assignment, also when the target is already gone.
export function advanceRack(w: GameWorld, e: Actor) {
  const s = service(e),
    course = s.flight?.fighter
  if (!course) return
  const attacking = e.parts.order.kind === 'attack' || e.parts.order.kind === 'bombard'
  if (course.release !== undefined && course.release <= w.tick) {
    delete course.release
    s.ammo = Math.max(0, s.ammo - 1)
    if (!s.ammo && attacking) course.returningAt = w.tick + 2
  }
  if (course.returningAt !== undefined && course.returningAt <= w.tick) {
    delete course.returningAt
    if (attacking) {
      stop(e)
      s.mission = { kind: 'rearm', target: s.factory }
    }
  }
}

export function flyFighter(w: GameWorld, e: Actor, cells: Occupation) {
  const s = service(e),
    d = spec(w, e),
    order = e.parts.order
  if (s.disabledUntil > w.tick || s.frozenUntil > w.tick) return
  const cfg = w.rules.strategy!,
    timing = cfg.timing!
  const p = position(e)
  const f = (s.flight ??= { height: 0, speed: 0, launch: 0 })
  const c: Fighter = (f.fighter ??= {
    x: p.x * 256,
    y: p.y * 256,
    bearing: (s.hull ?? s.facing * 32) * 256,
    step: 0,
    remaining: 0,
    phase: 'approach',
    check: w.tick + 3 + attackDelay(w),
    victim: order.kind === 'attack' ? order.target : 0,
  })
  const victim = order.kind === 'attack' ? w.get(order.target) : undefined
  const target = victim
    ? center(w.rules, victim)
    : order.kind === 'bombard' || order.kind === 'move'
      ? order.destination
      : undefined
  if (!target) return
  const returning = s.mission?.kind === 'rearm'
  if (returning) {
    if (c.phase !== 'landing') c.phase = 'return'
  } else if (order.kind === 'move') {
    c.phase = 'outbound'
  } else if (c.phase !== 'approach' || (victim?.id ?? 0) !== c.victim) {
    c.phase = 'approach'
    delete c.entry
    c.check = w.tick + 3 + attackDelay(w)
  }
  c.victim = victim?.id ?? 0
  e.parts.motor.next = null
  e.parts.motor.credit = 0
  s.parked = false
  delete s.halt
  if (c.phase === 'approach' && !c.entry) {
    const range = victim ? weaponChoice(w, e, victim)?.range : undefined
    c.entry = range ? attackEntry(w, c, target, range) : target
  }
  const waypoint = c.phase === 'approach' && c.entry ? c.entry : target
  const dx = waypoint.x * 256 - c.x,
    dy = waypoint.y * 256 - c.y
  const distance = Math.floor(Math.hypot(dx, dy))
  const age = (f.launch = Math.min(14, f.launch + 1))
  const level = d.flightLevel ?? timing.flightLevel!
  // A promoted ORCA still cruises at 35 leptons per tick. Its earlier
  // release comes from MaverickE.Range, not a faster locomotor.
  const top = Math.max(1, Math.floor((w.rules.units[e.type]!.speed * s.speedBoost) / 10000))
  const ramp = Math.max(0, age - 4)
  let speed = ramp >= 10 ? top : Math.floor((top * ramp) / 10)
  if (returning && distance < 50 && c.phase !== 'landing') {
    // A pad accepts the inbound heading. Freeze just the current
    // direction, without finishing a turn toward the centre of the pad.
    c.phase = 'landing'
    c.bearing = direction(c)
    c.remaining = c.step = 0
  }
  if (c.phase === 'landing') {
    // Slow to the taxi speed before reducing altitude. Being over the
    // dock is not a landing. The runway only rearms a grounded plane.
    const stride = Math.min(5, distance)
    c.x += distance > 5 ? Math.round((dx * stride) / distance) : dx
    c.y += distance > 5 ? Math.round((dy * stride) / distance) : dy
    f.height = Math.max(0, f.height - Math.max(20, Math.min(50, Math.floor(f.height / 20))))
    speed = stride
  } else {
    if (age >= 3) f.height = Math.min(level, f.height + 20)
    if (c.returningAt !== undefined) {
      // The attack ends with a short braking turn before requesting
      // a pad. If no pad answers, the wreck keeps the reduced speed.
      speed =
        distance < 50
          ? Math.max(1, Math.floor(top / 3))
          : Math.max(1, Math.floor(f.speed / 100) - Math.ceil(top / 10))
    } else if (returning) {
      const goal = Math.max(5, Math.trunc((top * distance) / Math.max(1, timing.brakingDistance)))
      speed = Math.min(speed, Math.max(goal, Math.floor(f.speed / 100) - Math.ceil(top / 10)))
    }
    const step = planeMotion(speed, direction(c))
    c.x += step.x
    c.y += step.y
    if (age >= 3 && (dx || dy)) {
      // Hold the attack run while the rack is cycling. Correct the
      // nose toward the next destination when the run is complete.
      if (c.release === undefined || w.tick >= c.release) turn(c, dx, dy, d.flightTurnRate!)
    }
  }
  f.speed = speed * 100
  s.flightHeading = s.facing = ((direction(c) + 4096) >>> 13) & 7
  if (c.remaining) c.remaining--
  const { width, height } = w.rules.map
  c.x = Math.max(0, Math.min(256 * (width - 1), c.x))
  c.y = Math.max(0, Math.min(256 * (height - 1), c.y))
  const cell = { x: Math.round(c.x / 256), y: Math.round(c.y / 256) }
  if (terrainSpeed(w.rules, 'air', cell)) movePlane(w, e, cells, cell)
  if (c.phase === 'outbound' && distance < 256) {
    stop(e)
  } else if (c.phase === 'landing' && f.height === 0 && same(position(e), target)) {
    s.parked = true
    s.hull = (direction(c) >>> 8) & 255
    s.workAt = w.tick + d.reload
    delete s.flight
    stop(e)
  }
}
