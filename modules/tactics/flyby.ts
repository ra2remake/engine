import { direction, turn, type Turn } from './angles.js'
import { center, emitUnit, findExit, house, service, spec, surface, tagged } from './base.js'
import { attackEntry } from './fighter.js'
import { planeMotion } from './flight.js'
import {
  CELL,
  stop,
  facing,
  inside,
  position,
  terrainSpeed,
  weaponFor,
  type Actor,
  type GameWorld,
  type Point,
} from './model.js'
import type { Occupation } from './occupation.js'
import { movePlane } from './wing-flight.js'
import { descentTicks } from './parachute.js'

// Continuous flight relative to the centre of cell 0,0. The transport
// holds undeployed soldiers as cargo, never as visible ground objects.
export interface Flyby extends Point, Turn {
  launch: number
  check: number
  phase: 'approach' | 'drop' | 'return' | 'flyby'
  cargo?: { type: string; count: number; initial: number; passes: number }
  photographed?: true
  entry?: Point
}

function edgePoint(w: GameWorld, fallback: Point) {
  const edge = w.rules.map.match?.flightEdge
  if (!edge) return fallback
  const step = w.random.below('flight:edge', edge.length)
  const p = { x: edge.x + step, y: edge.y - step }
  return inside(w.rules.map, p) ? p : fallback
}

// Clipping LocalSize leaves the edge waypoint just outside some maps.
// Keep this waypoint for the actual course and reserve the first legal
// air cell for visibility, collision and targeting.
function entry(w: GameWorld, from: Point, target: Point, type: string) {
  const n = Math.max(1, Math.abs(from.x - target.x), Math.abs(from.y - target.y))
  for (let i = 0; i <= n; i++) {
    const p = {
      x: from.x + Math.round(((target.x - from.x) * i) / n),
      y: from.y + Math.round(((target.y - from.y) * i) / n),
    }
    if (!terrainSpeed(w.rules, 'air', p)) continue
    const busy = [...w.entities()].some(
      (a) => w.rules.units[a.type]!.movement === 'air' && position(a).x === p.x && position(a).y === p.y,
    )
    return busy ? findExit(w, p, type, { width: 1, height: 1 }, 4) : p
  }
  return null
}

export function flyby(
  w: GameWorld,
  owner: number,
  target: Point,
  from: Point,
  amount?: number,
  dropType?: string,
) {
  const photo = amount === undefined
  const type = Object.keys(w.rules.units).find((k) =>
    tagged(w.rules, k, photo ? 'recon-plane' : 'drop-plane'),
  )
  if (!type || !terrainSpeed(w.rules, 'air', target)) return false
  const start = edgePoint(w, from),
    exit = edgePoint(w, start)
  const at = entry(w, start, target, type)
  if (!at) return false
  const plane = emitUnit(w, owner, type, at),
    s = service(plane),
    cfg = w.rules.strategy!
  const course: Flyby = {
    x: start.x * 256,
    y: start.y * 256,
    bearing: 0,
    step: 0,
    remaining: 0,
    launch: w.tick,
    check: w.tick + 1,
    phase: 'approach',
  }
  if (!photo) {
    const side = cfg.sides[house(w, owner).faction]!
    const count = amount || side.dropCount
    course.cargo = { type: dropType ?? side.drop, count, initial: count, passes: 5 }
  }
  // The camera's Range governs when photography starts. Damage is the
  // radius of each image centred on the plane, not on the destination.
  const camera = photo ? weaponFor(w.rules, plane) : undefined
  const range = photo ? Math.trunc((camera?.range ?? 0) / 100) : cfg.timing!.paradropRadius!
  const speed = Math.max(1, Math.trunc(w.rules.units[type]!.speed / 100))
  const { width, height } = w.rules.map
  const lifetime = 1024 + Math.ceil((512 * (width + height)) / speed)
  s.sortie = { target, exit, course, range, until: w.tick + lifetime }
  s.flight = { height: cfg.timing!.flightLevel!, speed: 0, launch: 0 }
  s.flightHeading = s.facing = facing(start, target)
  return true
}

// A single Airstrike team shares the same edge waypoint. Its members
// are separate units even while their flight paths overlap. Each turns
// back to its own point on the entry edge after firing or a recall.
// A cancelled designation may be resumed even on the same building.
// Keep the original planes, turn rate and remaining ammunition.
export function redirectStrike(w: GameWorld, caller: Actor, victim: Actor) {
  const designation = service(caller).designation
  if (!designation || designation.finished !== undefined) return
  const target = center(w.rules, victim)
  for (const e of w.entities()) {
    const s = e.parts.service,
      flight = s?.sortie
    if (flight?.caller !== caller.id || !flight.course || !s?.ammo || e.owner !== caller.owner) continue
    if (!flight.returning && e.parts.order.kind === 'attack' && e.parts.order.target === victim.id)
      continue
    flight.target = target
    delete flight.course.entry
    delete flight.returning
    flight.course.phase = 'approach'
    flight.course.check = w.tick + 1
    e.parts.order = { kind: 'attack', target: victim.id }
    designation.target = victim.id
    designation.start = w.tick
  }
}

export function sendStrike(
  w: GameWorld,
  caller: Actor,
  type: string,
  count: number,
  victim: Actor,
  fallback: Point,
) {
  const owner = caller.owner,
    target = center(w.rules, victim)
  const status = service(caller)
  if (status.designation && status.designation.finished === undefined) {
    redirectStrike(w, caller, victim)
    return
  }
  const cfg = w.rules.strategy!,
    level = cfg.timing!.flightLevel!
  const start = edgePoint(w, fallback)
  const speed = Math.max(1, Math.trunc(w.rules.units[type]!.speed / 100))
  const { width, height } = w.rules.map
  const until = w.tick + 1024 + Math.ceil((512 * (width + height)) / speed)
  for (let i = 0; i < count; i++) {
    const at = entry(w, start, target, type)
    if (!at) break
    const e = emitUnit(w, owner, type, at),
      s = service(e)
    const check = w.tick + 3 + Number(i === 0) + (cfg.timing!.attackMissionRate ?? 14)
    const course: Flyby = {
      x: start.x * 256,
      y: start.y * 256,
      bearing: 0,
      remaining: 0,
      step: 0,
      phase: 'approach',
      launch: w.tick,
      check,
    }
    s.sortie = { target, exit: edgePoint(w, start), course, range: 0, until, caller: caller.id }
    s.flight = { height: level, speed: 0, launch: 0 }
    s.facing = s.flightHeading = 0
    e.parts.order = { kind: 'attack', target: victim.id }
    status.designation = { target: victim.id, start: w.tick }
  }
}

// Attack phase 1 looks for a waypoint between one cell and Range-1
// (0x41988e). Phase 4 checks for release once per mission cycle. An
// out-of-range result goes back through phases 5, 1 and 3.
function strikeMission(w: GameWorld, e: Actor, c: Flyby) {
  const s = service(e),
    flight = s.sortie!,
    caller = w.get(flight.caller!)
  const order = caller?.parts.order,
    attack = e.parts.order
  if (
    !flight.returning &&
    (!caller ||
      caller.owner !== e.owner ||
      order?.kind !== 'attack' ||
      attack.kind !== 'attack' ||
      order.target !== attack.target ||
      !w.get(attack.target))
  ) {
    // A change of destination by the spotter also recalls the team.
    flight.returning = true
    c.phase = 'return'
    c.check = w.tick
    stop(e)
  }
  if (c.phase === 'return') return true
  const range = weaponFor(w.rules, e)?.range ?? 0
  if (range <= 2 * CELL) {
    c.check = w.tick + 1
    return false
  }
  c.entry ??= attackEntry(w, c, flight.target, range)
  if (w.tick >= c.check) {
    const distance = Math.floor(Math.hypot(flight.target.x * 256 - c.x, flight.target.y * 256 - c.y))
    if (distance * 100 > range) {
      c.entry = attackEntry(w, c, flight.target, range)
      const rate = w.rules.strategy!.timing!.attackMissionRate ?? 14
      c.check = w.tick + 2 + 2 * rate
    }
  }
  return true
}

function unload(w: GameWorld, e: Actor, c: Flyby, cells: Occupation) {
  const cargo = c.cargo!
  // Alternate half a cell either side of the fuselage. If the cell
  // is blocked the same passenger stays aboard for another attempt.
  const side = (cargo.initial - cargo.count) % 2 === 0 ? 1 : -1
  const step = planeMotion(128, (direction(c) - side * 16383) & 65535)
  const p = { x: Math.round((c.x + step.x) / 256), y: Math.round((c.y + step.y) / 256) }
  if (!terrainSpeed(surface(w), w.rules.units[cargo.type]!.movement, p)) return
  const slot = cells.spawnSlot(p, e.owner, 2 + w.random.below('airdrop:slot', 3))
  if (!slot) return
  if (cargo.count === cargo.initial) {
    const data = { owner: e.owner, ability: 'airdrop', ...service(e).sortie!.target }
    w.emit('ability:activated', data)
    w.emit('ability:impact', data)
  }
  cargo.count--
  cargo.passes = 5
  const soldier = emitUnit(w, e.owner, cargo.type, p),
    trooper = service(soldier)
  trooper.origin = 'airdrop'
  trooper.subcell = slot
  trooper.droppingUntil = trooper.disabledUntil = w.tick + descentTicks(w.rules.strategy!.timing!)
  cells.put(soldier, p)
}

// 0x4158e0 / 0x415960. Both missions sample before the locomotor
// advances. Once on the run the aircraft holds its heading, even after
// crossing the target. A successful drop restores the five-pass budget.
function mission(w: GameWorld, e: Actor, c: Flyby, cells: Occupation) {
  const flight = service(e).sortie!
  if (w.tick < c.check || c.phase === 'return') return
  const distance = Math.floor(Math.hypot(flight.target.x * 256 - c.x, flight.target.y * 256 - c.y))
  if (!c.cargo) {
    // 0x4155f0 / 0x4157c0. Photograph a strip along the path, including
    // the far side. Ordinary exploration retains it on no-fog maps.
    if (distance <= flight.range) {
      const p = position(e)
      const range = weaponFor(w.rules, e)?.damage ?? 0
      w.globals.economy!.scans.push({
        owner: e.owner,
        target: { x: p.x, y: p.y },
        range,
        until: w.tick + 180,
      })
      if (!c.photographed) {
        w.emit('ability:impact', { owner: e.owner, ability: 'scan', ...p })
        c.photographed = true
      }
    }
    c.check = w.tick + (c.phase === 'flyby' ? 3 : 16)
    if (c.phase === 'approach' && distance <= 768) {
      c.phase = 'flyby'
      c.check = w.tick + 1
    }
  } else if (c.phase === 'approach') {
    c.check = w.tick + 3
    if (distance <= flight.range) {
      c.phase = 'drop'
      c.cargo.passes--
      c.check = w.tick + 1
    }
  } else {
    c.check = w.tick + 5
    if (!c.cargo.count || distance > flight.range) {
      if (c.cargo.count && c.cargo.passes > 0) {
        c.phase = 'approach'
        c.check = w.tick + 1
      } else {
        c.phase = 'return'
        flight.returning = true
      }
    } else unload(w, e, c, cells)
  }
}

export function advanceFlyby(w: GameWorld, e: Actor, cells: Occupation) {
  const s = service(e),
    flight = s.sortie!,
    c = flight.course!,
    f = s.flight!
  const age = w.tick - c.launch
  if (age <= 0 || s.frozenUntil > w.tick) return
  const approach = c.phase === 'approach'
  const strike = !!flight.caller
  if (strike) {
    if (!strikeMission(w, e, c)) return
  } else mission(w, e, c, cells)
  const cfg = w.rules.strategy!,
    level = cfg.timing!.flightLevel!
  const top = Math.max(
    1,
    Math.floor(
      (w.rules.units[e.type]!.speed * (c.cargo ? (cfg.airdropSpeedPercent ?? 100) : 100)) / 10000,
    ),
  )
  const ramp = Math.max(0, age - (strike ? 2 : 1))
  const speed = age === 1 && !strike ? 5 : Math.floor((top * Math.min(10, ramp)) / 10)
  f.speed = speed * 100
  f.launch = Math.min(13, age)
  if (!strike) f.height = Math.max(0, Math.min(level, level - 50 + (age - 1) * (c.cargo ? 10 : 20)))
  const rate = spec(w, e).flightTurnRate!
  const returning = c.phase === 'return' && w.tick >= c.check
  const goal = returning ? flight.exit : (c.entry ?? flight.target)
  if (age === 1 && !strike) turn(c, goal.x * 256 - c.x, goal.y * 256 - c.y, rate)
  const heading = age === 1 && !strike ? c.bearing : direction(c)
  const step = planeMotion(speed, heading)
  c.x += step.x
  c.y += step.y
  s.flightHeading = s.facing = ((heading + 4096) >>> 13) & 7
  const dx = goal.x * 256 - c.x,
    dy = goal.y * 256 - c.y
  if (returning && dx * dx + dy * dy < 256 ** 2) {
    w.remove(e.id)
    return
  }
  if ((approach || c.phase === 'approach' || returning) && (dx || dy)) turn(c, dx, dy, rate)
  if (c.remaining) c.remaining--
  const cell = { x: Math.round(c.x / 256), y: Math.round(c.y / 256) }
  if (!terrainSpeed(w.rules, 'air', cell)) {
    if (c.phase === 'flyby' || c.phase === 'return') {
      w.remove(e.id)
      return
    }
    // A turn begun right at a map edge can take the aircraft briefly
    // outside. Keep its last valid occupied cell until it flies back.
    const { width, height } = w.rules.map
    c.x = Math.max(0, Math.min(256 * (width - 1), c.x))
    c.y = Math.max(0, Math.min(256 * (height - 1), c.y))
    return
  }
  movePlane(w, e, cells, cell)
}
