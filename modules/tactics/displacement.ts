import { surface, shedParasite, findExit } from './base.js'
import type { Service } from './strategy.js'
import { advancePull, pulledCell, pullFacing, releasePull, startPull } from './magnetic.js'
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
  // The original checks the victim's locomotor after the swap back.
  // A destroyer survives a drop into water. A hovercraft can land on shore.
  const dropped = !!s.lift
  const native = !!s.lift?.course
  const splashdown = dropped && !native && terrainSpeed(surface(w), 'marine', at) > 0
  delete s.lift
  s.mission = null
  s.blocked = 0
  s.disabledUntil = Math.max(w.tick + (dropped && !native ? 21 : 1), s.disabledUntil)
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
  let host: Actor | undefined,
    vehicle: Actor | undefined,
    infantry = false
  for (const other of w.entities()) {
    if (other.id === e.id || departing?.has(other.id) || airborne(w, other)) continue
    if (building(spec(w, other))) {
      if (same(nearActor(w, at, other), at)) host = other
    } else if (same(position(other), at)) {
      if (!native) fatalImpact(w, other, source)
      else if (spec(w, other).group === 'infantry') infantry = true
      else vehicle = other
    }
  }
  if (native && (host || vehicle)) {
    // 0x74621D computes the damage before killing the falling unit. Crush
    // covers the landing cell, then C4 hits the structure under it. Both
    // use 100% Verses for all stock armours.
    const rules = w.rules.strategy!
    const amount = Math.trunc(
      ((rules.currentStrengthDamage ? e.parts.health.hp : w.rules.units[e.type]!.hp) *
        rules.crashPercent) /
        100,
    )
    fatalImpact(w, e, source)
    injure(w, host ?? vehicle!, amount, source, true, undefined, 'crush')
    if (host) injure(w, host, amount, source, true, undefined, 'crush')
    return
  }
  if (native && infantry && !crash) {
    // Infantry subcells can coexist with a landing in the original. Keep
    // the troopers alive and reserve the nearest free vehicle cell here.
    const free = findExit(w, at, e.type, undefined, 3, e.id)
    if (free) e.parts.position = free
    else fatalImpact(w, e, source)
    return
  }
  if (host) {
    const amount = Math.ceil((w.rules.units[e.type]!.hp * w.rules.strategy!.crashPercent) / 100)
    fatalImpact(w, e, source)
    injure(w, host, amount, source)
  } else if (crash) fatalImpact(w, e, source)
}

// Freeze the source membership now. Units entering the zone later cannot
// hitch a ride, and casualties during the animation are never resurrected.
export function freezeGroup(w: GameWorld, origin: Point, radius: number, until: number) {
  const members: number[] = []
  for (const e of w.entities()) {
    const p = position(e)
    if (
      e.parts.missile ||
      building(spec(w, e)) ||
      w.rules.units[e.type]!.movement === 'air' ||
      Math.max(Math.abs(p.x - origin.x), Math.abs(p.y - origin.y)) > radius
    )
      continue
    const s = service(e)
    if (s.lift || s.erasers || s.frozenUntil > w.tick || s.mineRestUntil || s.leap) continue
    s.frozenUntil = until
    stop(e)
    members.push(e.id)
  }
  return members
}

export function displaceGroup(
  w: GameWorld,
  origin: Point,
  target: Point,
  source: number,
  members: number[],
) {
  const group = members.map((id) => w.get(id)).filter((e): e is Actor => !!e)
  const moving = new Set(group.map((e) => e.id))
  for (const e of group) {
    if (!w.get(e.id)) continue
    if (!service(e).erasers) service(e).frozenUntil = 0
    if (spec(w, e).group === 'infantry' && !tagged(w.rules, e.type, 'chronojump')) {
      injure(w, e, e.parts.health.hp, source, true, undefined, undefined, false, true)
      continue
    }
    const p = position(e)
    shedParasite(w, e)
    if (e.parts.control.controller !== null) e.parts.control.warped = true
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
    (rules.units[e.type]!.movement === 'air' &&
      !e.parts.service?.parked &&
      (!!e.parts.service?.flight?.height || !landedEmplacement(rules, e)))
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
  const focus = s.turret && target.parts.order.kind === 'attack' ? target.parts.order.target : undefined
  delete service(target).halt
  stop(target)
  s.mission = null
  s.deployed = false
  const p = position(target),
    o = position(source)
  s.lift = { source: source.id, weapon, origin: { ...p }, end: { ...o }, start: w.tick, step: 0 }
  // Pulling cancels orders and fire, but a vehicle can keep a living
  // target in its sights until the magnet lets go.
  if (focus !== undefined) s.lift.focus = focus
  const controls = w.rules.strategy!.timing?.magnetic
  if (controls) {
    const blocked = occupiedCells(w, target.id)
    const adjacent = [...ring(o)].filter((v) => inside(w.rules.map, v))
    const clear = adjacent.filter((v) => !blocked.has(pointKey(w, v)))
    const cells = clear.length ? clear : adjacent
    if (cells.length) {
      const aim = cells[w.random.below('magnet:landing', cells.length)]!
      s.lift.course = startPull(p, aim, controls, s.hover?.height)
      // The suspended hovercraft no longer bobs or keeps driving. Resume
      // its regular hover motion from the surface only after it lands.
      delete s.hover
    }
  }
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
  if (beam.course)
    return {
      moving: null,
      travel: 0,
      altitude: beam.course.height,
      offset: { x: beam.course.x - position(e).x * 256, y: beam.course.y - position(e).y * 256 },
    }
  const progress = tick - 1 - beam.start - ascent - beam.step * interval
  return {
    moving: progress < 0 ? null : pullPosition(beam, beam.step + 1),
    travel: Math.max(0, Math.min(1000, Math.floor((progress * 1000) / interval))),
  }
}

const ahead = [0, 1, 1, 1, 0, -1, -1, -1]
function clearance(w: GameWorld, c: NonNullable<NonNullable<Service['lift']>['course']>) {
  const cell = pulledCell(c)
  // 0x54d89c rounds the temporary flight facing to eight directions.
  // CellClass 0x4850ed counts a ground vehicle as 85 leptons. Buildings
  // contribute their actual art height. On departure the two are averaged.
  const sector = ((pullFacing(c) + 4096) >> 13) & 7
  const next = { x: cell.x + ahead[sector]!, y: cell.y + ahead[(sector + 6) & 7]! }
  let front = 0,
    rear = 0
  for (const actor of w.entities()) {
    const d = spec(w, actor)
    const height = d.roofHeight
      ? d.roofHeight * 104
      : (d.group === 'vehicle' || d.group === 'naval') && !airborne(w, actor)
        ? 85
        : 0
    if (!height) continue
    if (same(nearActor(w, next, actor), next)) front = Math.max(front, height)
    if (same(nearActor(w, cell, actor), cell)) rear = Math.max(rear, height)
  }
  return Math.max(front, Math.floor((front + rear) / 2))
}

// Run after firing and deaths. No new shot is needed to maintain a beam.
// The target occupies its own height layer until the final landing.
export function advanceLift(w: GameWorld, e: Actor, move: boolean) {
  const lift = service(e).lift
  if (!lift) return false
  const shooter = w.get(lift.source),
    order = shooter?.parts.order
  const c = lift.course
  const linked = c?.released === undefined && shooter && order?.kind === 'attack' && order.target === e.id
  const live =
    linked &&
    same(position(shooter), lift.end) &&
    !service(shooter).lift &&
    service(shooter).disabledUntil <= w.tick &&
    service(shooter).frozenUntil <= w.tick &&
    service(e).shieldUntil <= w.tick
  if (c) {
    const jet = w.rules.strategy!.timing!.magnetic!
    if (move && w.tick === lift.start + 2 && c.released === undefined)
      c.height = Math.max(0, c.height - jet.climb)
    if (move && w.tick > lift.start + 2 && c.released !== w.tick) {
      const { width, height } = w.rules.map
      const water =
        !c.fall &&
        terrainSpeed(surface(w), 'marine', c.released === undefined ? c.aim : pulledCell(c)) > 0
      advancePull(c, jet, w.tick, c.fall ? 0 : clearance(w, c), width, height, water)
      e.parts.position = pulledCell(c)
    }
    if (!live) releasePull(c, w.tick, jet)
    if (c.released === undefined) return false
    if (linked) {
      stop(shooter)
      service(shooter).scanAfter = w.tick + 5
    }
    if (c.height > 0) return false
    land(w, e, position(e), lift.source)
    return true
  }
  if (live) {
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
