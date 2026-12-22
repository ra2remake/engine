import { planeMotion } from './flight.js'
import { angle, direction, turn, turnTo, turnScale, type Turn } from './angles.js'
import { nearActor, pointKey, service, spec } from './base.js'
import { position, same } from './model.js'
import type { Actor, GameWorld, Point } from './model.js'
import type { Occupation } from './occupation.js'

// Ship-launched aircraft fly past their target. Their continuous position
// (leptons from the centre of cell 0,0) is independent of occupancy, so
// simultaneous sorties can cross without blocking one another.
export interface DeckCourse extends Point, Turn {
  aim: Turn
  launch: number
  approach: number
  throttle: number
  rally?: number
  assess: number
  check?: true
  release?: number
  overrun?: number
  lastAim?: Point
  exit?: Point
  down?: true
}

function separation(heading: number, dx: number, dy: number) {
  const desired = Math.trunc((Math.PI / 2 - angle(-dy, dx)) * turnScale)
  return Math.abs(((desired - heading + 98304) & 65535) - 32768)
}

// Attack phase 3 checks horizontal range. Phase 4 tests the weapon facing
// (+0x3a0), independently of the flight bearing (+0x388). A carrier's
// leading plane can fly straight over the target while still aiming aft.
export function beginPass(w: GameWorld, c: DeckCourse, target: Point, range: number) {
  const tick = w.tick
  if (c.release !== undefined) return tick >= c.release
  if (tick < c.assess) return false
  const dx = target.x * 256 - c.x,
    dy = target.y * 256 - c.y
  if ((dx * dx + dy * dy) * 10000 >= range * range) return false
  if (!c.check) {
    c.check = true
    return false
  }
  delete c.check
  if (separation(direction(c.aim), dx, dy) <= 2048)
    c.release = tick + 1 // 0x41aa5a
  else {
    // A failed check restarts Attack after 45 frames (0x4183f3).
    c.assess = tick + 1 + 45 + (w.rules.strategy!.timing?.attackMissionRate ?? 14)
  }
  return false
}

export function endPass(w: GameWorld, c: DeckCourse, target: Point, range: number, speed: number) {
  c.overrun = w.tick + Math.floor((range + 102400) / Math.max(100, speed))
  const edge = w.rules.map.match?.flightEdge
  if (edge) {
    const offset = w.random.below('wing:edge', edge.length)
    c.lastAim = { x: target.x, y: target.y }
    c.exit = { x: edge.x + offset, y: edge.y - offset }
  }
}

// At Attack phase 10 the aircraft briefly heads for a random point on
// the house's entry edge (0x418c4f, 0x4aa629). The next spawner pulse
// after the mission switch redirects it to the parent ship.
function returnPoint(w: GameWorld, c: DeckCourse, ship: Actor) {
  if (c.exit && c.overrun !== undefined) {
    if (w.tick === c.overrun && c.lastAim) return c.lastAim
    const first = c.overrun + 2
    const pulse = first + (((service(ship).deckPhase ?? 0) + 10 - (first % 10)) % 10)
    if (w.tick < pulse) return c.exit
    delete c.exit
    delete c.lastAim
  }
  return position(ship)
}

// During assembly the spawner gives a holding point north of the
// carrier at launch and south of it on subsequent ten-frame pulses.
// Each Move mission briefly resets that point to the deck itself.
function assembly(w: GameWorld, c: DeckCourse) {
  const age = w.tick - c.launch
  if (age < 10) return -256
  if (c.rally !== undefined && w.tick >= c.rally) {
    if (Math.floor(age / 10) === Math.floor((c.rally - c.launch) / 10)) return 0
    c.rally += 3 + (w.rules.strategy!.timing?.moveMissionRate ?? 14)
  }
  return 256
}

export function advanceWing(w: GameWorld, e: Actor, occupation: Occupation) {
  const s = service(e),
    wing = s.wing!,
    c = wing.course!,
    f = s.flight!
  const ship = w.get(wing.carrier)
  if (!ship || c.down || s.disabledUntil > w.tick || s.frozenUntil > w.tick) return
  const order = e.parts.order,
    target = order.kind === 'attack' && w.get(order.target)
  const forming = w.tick < c.approach
  const returning = wing.returning && (c.overrun ?? 0) <= w.tick
  const aim = returning
    ? returnPoint(w, c, ship)
    : forming
      ? position(ship)
      : target
        ? nearActor(w, position(e), target)
        : order.kind === 'bombard'
          ? order.destination
          : undefined
  const cfg = w.rules.strategy!.timing!
  const top = Math.max(1, Math.floor(w.rules.units[e.type]!.speed / 100))
  f.launch = Math.min(13, f.launch + 1)
  const distance = aim ? Math.hypot(aim.x * 256 - c.x, aim.y * 256 - c.y) : Infinity
  const landing = returning && !c.exit && distance < 50
  if (landing) {
    f.height = Math.max(0, f.height - Math.max(20, Math.min(50, Math.ceil(f.height / 20))))
    if (!f.height) c.down = true
  } else f.height = Math.min(cfg.flightLevel!, f.height + 20)
  // The engine consumes the previous throttle then updates it by .1.
  const throttle = c.throttle
  let speed = Math.floor((top * throttle) / 10000)
  if (landing) speed = distance < 5 ? 0 : 5
  f.speed = speed * 100
  const heading = direction(c)
  const step = planeMotion(speed, heading)
  const { width, height } = w.rules.map
  c.x = Math.max(0, Math.min(256 * (width - 1), c.x + step.x))
  c.y = Math.max(0, Math.min(256 * (height - 1), c.y + step.y))
  s.flightHeading = s.facing = ((heading + 4096) >>> 13) & 7
  let goal = 10000
  if (aim && (returning || c.release === undefined)) {
    const dx = aim.x * 256 - c.x,
      dy = aim.y * 256 - c.y + (forming && !returning ? assembly(w, c) : 0)
    const gap = Math.floor(Math.hypot(dx, dy))
    if (forming || returning)
      goal = Math.max(1000, Math.min(10000, Math.floor((gap * 10000) / Math.max(1, cfg.brakingDistance))))
    if (dx || dy) {
      const rate = spec(w, e).flightTurnRate!
      // Within three cells only correct the nose within a 45-degree
      // cone. The secondary facing continues to follow the destination.
      if (gap > 768 || separation(heading, dx, dy) <= 8192) turn(c, dx, dy, rate)
      // Near the holding cell Move uses the default aircraft pose.
      if ((forming || returning) && gap < 256) turnTo(c.aim, 16384, rate)
      else turn(c.aim, dx, dy, rate)
    }
  }
  c.throttle = landing ? 0 : Math.max(throttle - 1000, Math.min(throttle + 1000, goal))
  if (c.remaining) c.remaining--
  if (c.aim.remaining) c.aim.remaining--
  const cell = { x: Math.round(c.x / 256), y: Math.round(c.y / 256) }
  movePlane(w, e, occupation, cell)
}

export function movePlane(w: GameWorld, e: Actor, occupation: Occupation, cell: Point) {
  if (!same(cell, position(e)) && !occupation.air.has(pointKey(w, cell))) {
    occupation.move(e, cell)
    w.emit('unit:moved', { entity: e.id, unit: e.type, owner: e.owner, ...cell })
    for (const [zone, at] of Object.entries(w.rules.map.zones))
      if (same(cell, at))
        w.emit('zone:entered', { zone, entity: e.id, unit: e.type, owner: e.owner, ...cell })
  }
}
