import { surface, shedParasite } from './base.js'
import type { Actor, GameWorld, Point, ReadActor } from './model.js'
import { CELL, distanceSquared, inside, position, same, stop, terrainSpeed } from './model.js'
import {
  occupiedCells,
  landedEmplacement,
  ring,
  tagged,
  building,
  intactObstacle,
  nearActor,
  pointKey,
  service,
  spec,
} from './base.js'
import { tractorTarget } from './interaction.js'
import { injure } from './combat.js'

// An involuntary landing is not pathfinding or a request to crush.
// Cleanup, passenger losses and kill credit still use the normal death path.
export function fatalImpact(w: GameWorld, e: Actor, source: number) {
  injure(w, e, e.parts.health.hp, source, false, undefined, 'crush', false, true)
}

function land(w: GameWorld, e: Actor, at: Point, source: number, departing?: ReadonlySet<number>) {
  if (!inside(w.rules.map, at)) {
    fatalImpact(w, e, source)
    return
  }
  delete service(e).halt
  stop(e)
  const s = service(e)
  // A magnetic drop hits the water at speed. A Chronosphere transports a
  // vehicle intact, so only normal movement compatibility applies there.
  const dropped = !!s.lift
  const splashdown = dropped && terrainSpeed(surface(w), 'marine', at) > 0
  delete s.lift
  s.mission = null
  s.blocked = 0
  s.disabledUntil = Math.max(w.tick + (dropped ? 21 : 1), s.disabledUntil)
  const movement = w.rules.units[e.type]!.movement
  const obstacle =
    intactObstacle(w, pointKey(w, at)) ||
    [...w.entities()].some(
      (u) =>
        building(spec(w, u)) &&
        (tagged(w.rules, u.type, 'wall') || tagged(w.rules, u.type, 'scenery')) &&
        same(nearActor(w, at, u), at),
    )
  if (obstacle && !splashdown) {
    const occupied = occupiedCells(w, e.id)
    const clear = [...ring(at, 1, 1)].find(
      (p) =>
        terrainSpeed(surface(w), movement, p) &&
        !occupied.has(pointKey(w, p)) &&
        !intactObstacle(w, pointKey(w, p)) &&
        (!!w.rules.map.match!.underDeck?.[pointKey(w, p)] ||
          !w.globals.economy!.bridgeDamage[pointKey(w, p)] ||
          w.globals.economy!.bridgeDamage[pointKey(w, p)]! < w.rules.strategy!.bridgeStrength),
    )
    if (!clear) {
      fatalImpact(w, e, source)
      return
    }
    at = clear
  }
  e.parts.position = { ...at }
  const key = pointKey(w, at)
  const broken =
    !w.rules.map.match?.underDeck?.[key] &&
    (w.globals.economy!.bridgeDamage[key] ?? 0) > 0 &&
    w.globals.economy!.bridgeDamage[key] === w.rules.strategy!.bridgeStrength
  const crash =
    splashdown ||
    broken ||
    intactObstacle(w, key) ||
    !terrainSpeed(surface(w), w.rules.units[e.type]!.movement, at)
  let host: Actor | undefined
  for (const other of w.entities()) {
    if (other.id === e.id || departing?.has(other.id) || airborne(w, other)) continue
    if (building(spec(w, other))) {
      if (same(nearActor(w, at, other), at)) host = other
    } else if (same(position(other), at)) fatalImpact(w, other, source)
  }
  if (host) {
    // A vehicle falling on a structure transfers its mass only once.
    const amount = Math.ceil((w.rules.units[e.type]!.hp * w.rules.strategy!.crashPercent) / 100)
    fatalImpact(w, e, source)
    injure(w, host, amount, source)
  } else if (crash) fatalImpact(w, e, source)
}

// Take the source footprint before moving any member. An overlap between
// the two squares is not a collision with a vehicle leaving in this batch.
export function displaceGroup(
  w: GameWorld,
  origin: Point,
  target: Point,
  radius: number,
  source: number,
) {
  const group = [...w.entities()].filter((e) => {
    const p = position(e),
      d = spec(w, e)
    return (
      !building(d) &&
      w.rules.units[e.type]!.movement !== 'air' &&
      !service(e).lift &&
      Math.max(Math.abs(p.x - origin.x), Math.abs(p.y - origin.y)) <= radius
    )
  })
  const moving = new Set(group.map((e) => e.id))
  for (const e of group) {
    if (!w.get(e.id)) continue
    if (spec(w, e).group === 'infantry') {
      fatalImpact(w, e, source)
      continue
    }
    const p = position(e)
    shedParasite(w, e)
    moving.delete(e.id)
    land(w, e, { x: p.x + target.x - origin.x, y: p.y + target.y - origin.y }, source, moving)
  }
}

const ascent = 8,
  interval = 24
export function airborne(w: GameWorld, e: ReadActor) {
  const { rules } = w
  if ((e.parts.service?.droppingUntil ?? 0) > w.tick) return true
  return (
    !!e.parts.service?.lift ||
    (rules.units[e.type]!.movement === 'air' && !e.parts.service?.parked && !landedEmplacement(rules, e))
  )
}
export function grab(w: GameWorld, source: Actor, target: Actor, weapon: string) {
  const s = service(target),
    order = source.parts.order
  if (
    s.lift ||
    !tractorTarget(w.rules, target.type) ||
    order.kind !== 'attack' ||
    order.target !== target.id
  )
    return
  delete service(target).halt
  stop(target)
  s.mission = null
  s.deployed = false
  const p = position(target),
    o = position(source)
  s.lift = { source: source.id, weapon, origin: { ...p }, end: { ...o }, start: w.tick, step: 0 }
}
export function pullPosition(
  v: NonNullable<NonNullable<ReadActor['parts']['service']>['lift']>,
  step: number,
) {
  const dx = v.end.x - v.origin.x,
    dy = v.end.y - v.origin.y
  const count = Math.max(1, Math.abs(dx), Math.abs(dy))
  return {
    x: v.origin.x + Math.round((step * dx) / count),
    y: v.origin.y + Math.round((step * dy) / count),
  }
}
export function liftMotion(e: ReadActor, tick: number) {
  const beam = e.parts.service?.lift
  if (!beam) return
  const progress = tick - 1 - beam.start - ascent - beam.step * interval
  return {
    moving: progress < 0 ? null : pullPosition(beam, beam.step + 1),
    travel: Math.max(0, Math.min(1000, Math.floor((progress * 1000) / interval))),
  }
}

// Run after firing and deaths. No new shot is needed to maintain a beam.
// The target occupies its own height layer until the final landing.
export function advanceLift(w: GameWorld, e: Actor, move: boolean) {
  const lift = service(e).lift
  if (!lift) return false
  const shooter = w.get(lift.source),
    order = shooter?.parts.order
  const linked = shooter && order?.kind === 'attack' && order.target === e.id
  if (
    linked &&
    same(position(shooter), lift.end) &&
    !service(shooter).lift &&
    service(shooter).disabledUntil <= w.tick &&
    service(shooter).frozenUntil <= w.tick &&
    service(e).shieldUntil <= w.tick
  ) {
    if (move && w.tick - lift.start >= ascent + (lift.step + 1) * interval)
      e.parts.position = pullPosition(lift, ++lift.step)
    if (distanceSquared(position(e), position(shooter)) > 2 * CELL * CELL) return false
  }
  if (linked) {
    stop(shooter)
    service(shooter).scanAfter = w.tick + 5
  }
  land(w, e, position(e), lift.source)
  return true
}
