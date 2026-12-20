import { routeKey } from './layers.js'
import type { Obstacles } from './path.js'
import { driveable, repairBay } from './foundation.js'
import { allied } from './model.js'
import type { GameWorld, Actor, Point } from './model.js'
import { same, position, terrainSpeed, stop, CELL, distanceSquared } from './model.js'
import {
  surface,
  landedEmplacement,
  brokenDeck,
  collapsed,
  footprint,
  pointKey,
  service,
  spec,
  tagged,
  ring,
} from './base.js'
import { injure, effect } from './combat.js'

const slots = [2, 4, 3]
export function crushable(w: GameWorld, vehicle: Actor, other: Actor) {
  if ((service(other).droppingUntil ?? 0) > w.tick) return false
  if (allied(w.rules, other.owner, vehicle.owner) || service(other).shieldUntil > w.tick) return false
  const d = spec(w, other)
  if (d.group === 'infantry')
    return tagged(w.rules, vehicle.type, 'crusher') && !tagged(w.rules, other.type, 'uncrushable')
  return (
    d.group === 'vehicle' &&
    tagged(w.rules, vehicle.type, 'omnicrusher') &&
    !tagged(w.rules, other.type, 'omnicrusher')
  )
}
// This table exists only for the movement phase. Ground and aircraft layers
// are independent; the next mover sees reservations made by earlier actors.
export class Occupation {
  // Vehicles can use an apron. Infantry still reserve their three
  // subcells only on normal terrain, outside every foundation.
  readonly aprons = new Set<number>()
  // Ground cells inside driveways are closed to through traffic. A
  // particular exit/service order grants access to just its host's cells.
  private readonly driveways = new Map<number, number>()
  private readonly depots = new Set<number>()
  readonly ground: Set<number>
  readonly gaps: readonly number[]
  readonly air = new Set<number>()
  readonly small = new Map<number, Actor[]>()
  constructor(readonly w: GameWorld) {
    const gaps = brokenDeck(w)
    this.gaps = gaps.filter((k) => !w.rules.map.match?.underDeck?.[k])
    this.ground = collapsed(w, gaps)
    for (const e of w.entities()) {
      const p = position(e),
        d = spec(w, e)
      if (e.parts.missile || service(e).lift) continue
      if (w.rules.units[e.type]!.movement === 'air') {
        this.air.add(pointKey(w, p))
        if (landedEmplacement(w.rules, e)) this.ground.add(pointKey(w, p))
        continue
      }
      if (d.group === 'infantry' || d.group === 'vehicle' || d.group === 'naval') this.put(e, p)
      else {
        const bay = tagged(w.rules, e.type, 'depot') ? repairBay(p, d) : null
        // Fully solid foundations have no special movement slots. Write
        // their cells in footprint order without allocating a point per tile.
        if (!bay && !d.exit && d.solidRows === d.width) {
          const width = w.rules.map.width
          for (let y = p.y; y < p.y + d.height; y++) {
            const first = y * width + p.x
            for (let k = first; k < first + d.width; k++) this.ground.add(k)
          }
          continue
        }
        if (bay) this.depots.add(e.id)
        for (const at of footprint(p, d)) {
          if (
            (bay && (driveable(p, d, at) || same(bay, at))) ||
            (d.exit && d.producers.includes('infantry')) ||
            (d.exit && d.producers.includes('vehicle') && driveable(p, d, at))
          ) {
            const k = pointKey(w, at)
            this.driveways.set(k, e.id)
            this.ground.add(k)
          } else if (driveable(p, d, at)) this.aprons.add(pointKey(w, at))
          else this.ground.add(pointKey(w, at))
        }
      }
    }
  }
  private put(e: Actor, p: Point) {
    const key = routeKey(this.w.rules.map.width, this.w.rules.map.height, p),
      list = this.small.get(key)
    // Most occupied cells hold one unit. Do not allocate a growable
    // backing store for every such cell at the start of every tick.
    if (list) list.push(e)
    else this.small.set(key, [e])
    this.ground.add(key)
  }
  // If two moving vehicles repeatedly replan into each other's next cell
  // only the lower priority one yields. Stable IDs break the symmetry.
  yieldTo(e: Actor, key: number) {
    return this.small.get(key)?.some((other) => other.id < e.id && other.parts.order.kind === 'move')
  }
  obstacles(e: Actor): Obstacles {
    const w = this.w
    if (w.rules.units[e.type]!.movement === 'air') return this.air
    const infantry = spec(w, e).group === 'infantry',
      crusher = tagged(w.rules, e.type, 'crusher')
    const s = service(e)
    // The ramp is private to the newborn vehicle until it crosses the door.
    const here = this.driveways.get(pointKey(w, position(e)))
    // A repaired vehicle may finish leaving. Once outside it cannot return
    // via a normal move, even when its route crosses the apron again.
    const leaving =
      here !== undefined && (this.depots.has(here) || (s.mission?.kind === 'exit' && here === s.factory))
        ? here
        : undefined
    const entering =
      s.mission?.kind === 'enter' &&
      this.depots.has(s.mission.target) &&
      (s.bomb || e.parts.health.hp < w.rules.units[e.type]!.hp)
        ? s.mission.target
        : undefined
    if (!infantry && !crusher && !leaving && !entering) return this.ground
    // Most checks concern just one cached step and its two corners.
    // Enumerate the full mask only when a new path is actually needed.
    const { ground, small, aprons, driveways } = this
    function blocked(k: number) {
      if (infantry && aprons.has(k)) return true
      if (!ground.has(k)) return false
      const site = driveways.get(k)
      if (site !== undefined) return (site !== leaving && site !== entering) || small.has(k)
      const list = small.get(k)
      if (!list) return true
      if (
        infantry &&
        list.length < slots.length &&
        list.every((r) => r.owner === e.owner && spec(w, r).group === 'infantry')
      )
        return false
      return !crusher || !list.every((r) => crushable(w, e, r))
    }
    return {
      has: blocked,
      *[Symbol.iterator]() {
        for (const key of ground) if (blocked(key)) yield key
        if (infantry) for (const key of aprons) if (!ground.has(key)) yield key
      },
    }
  }
  move(e: Actor, next: Point) {
    const w = this.w,
      p = position(e),
      { width, height } = w.rules.map,
      prev = routeKey(width, height, p),
      key = routeKey(width, height, next)
    if (w.rules.units[e.type]!.movement === 'air') {
      this.air.delete(prev)
      this.air.add(key)
      e.parts.position = next
      return
    }
    const dest = this.small.get(key) ?? []
    for (const victim of dest)
      if (crushable(w, e, victim))
        injure(w, victim, victim.parts.health.hp, e.id, true, undefined, 'crush')
    const survivors = dest.filter((a) => !!w.get(a.id))
    if (survivors.length) this.small.set(key, survivors)
    else this.small.delete(key)
    const remaining = this.small.get(prev)?.filter((a) => a.id !== e.id) ?? []
    if (remaining.length) this.small.set(prev, remaining)
    else {
      this.small.delete(prev)
      if (!this.driveways.has(prev)) this.ground.delete(prev)
    }
    const d = spec(w, e)
    if (d.group === 'infantry') {
      service(e).subcell = slots.find((n) => !survivors.some((a) => service(a).subcell === n)) ?? 2
    }
    if (d.group === 'infantry' || d.group === 'vehicle') this.put(e, next)
    else this.ground.add(key)
    e.parts.position = next
  }
}

export function jump(
  w: GameWorld,
  occupation: Occupation,
  e: Actor,
  goal: Point,
  range: number,
  occupied: Obstacles,
) {
  const move = w.rules.units[e.type]!.movement,
    p = position(e)
  const allowed = (a: Point) => terrainSpeed(surface(w), move, a) && !occupied.has(pointKey(w, a))
  let next = allowed(goal) && !range ? goal : undefined
  for (let r = 1; r <= Math.max(3, Math.floor(range / CELL)) && !next; r++) {
    const candidates = [...ring(goal, 1, 1, r)].filter(
      (at) => allowed(at) && (!range || distanceSquared(goal, at) <= range ** 2),
    )
    candidates.sort((a, b) => distanceSquared(p, a) - distanceSquared(p, b))
    next = candidates[0]
  }
  if (!next) {
    stop(e)
    return
  }
  // Map coordinates have 100 subunits per lepton. Only short jumps below
  // ChronoRangeMinimum use the fixed delay in the imported movement rules.
  const cfg = w.rules.strategy!
  const leptons = Math.sqrt(distanceSquared(p, next)) / 100
  const delay = !cfg.chronoTrigger
    ? 0
    : leptons < cfg.chronoThreshold
      ? cfg.chronoMinimum
      : Math.ceil(leptons / cfg.chronoDistance)
  occupation.move(e, { ...next })
  service(e).disabledUntil = w.tick + Math.round((delay * (cfg.chronoDelayPercent ?? 100)) / 100)
  if (e.parts.order.kind === 'move') {
    stop(e)
    if (service(e).mission?.kind === 'advance') service(e).mission = null
  }
  effect(w, 'unit:teleport', {
    entity: e.id,
    owner: e.owner,
    unit: e.type,
    fromX: p.x,
    fromY: p.y,
    ...next,
  })
}
