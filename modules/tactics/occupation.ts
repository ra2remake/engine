import { infantryDoor } from './foundation.js'
import { mayCollect } from './crates.js'
import { routeKey } from './layers.js'
import { chronoRecovery } from './timing.js'
import type { Obstacles } from './path.js'
import { driveable, repairBay, mineDoor } from './foundation.js'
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
  private heights?: Map<number, number>
  // Build this only when a jumpjet needs the clearance under its course.
  roof(x: number, y: number) {
    const width = this.w.rules.map.width
    if (x < 0 || x >= width || y < 0 || y >= this.w.rules.map.height) return 0
    if (!this.heights) {
      this.heights = new Map()
      for (const a of this.w.entities()) {
        const d = spec(this.w, a)
        if (!d.roofHeight) continue
        for (const cell of footprint(position(a), d))
          this.heights.set(cell.y * width + cell.x, d.roofHeight * 104)
      }
    }
    return this.heights.get(y * width + x) ?? 0
  }
  readonly air = new Set<number>()
  readonly small = new Map<number, Actor[]>()
  // Keep an approach cell through the whole pivot and drive, even
  // before motor.next is set. Already moving vehicles go first.
  private readonly claims = new Map<number, Actor>()
  claim(e: Actor, key: number) {
    if (
      !this.w.rules.strategy?.timing ||
      service(e).mission?.kind !== 'gather' ||
      spec(this.w, e).group !== 'vehicle'
    )
      return true
    const owner = this.claims.get(key)
    if (owner && owner.id !== e.id) return false
    this.claims.set(key, e)
    return true
  }
  constructor(readonly w: GameWorld) {
    const gaps = brokenDeck(w)
    this.gaps = gaps.filter((k) => !w.rules.map.match?.underDeck?.[k])
    this.ground = collapsed(w, gaps)
    for (const e of w.entities()) {
      const p = position(e),
        d = spec(w, e)
      if (e.parts.missile || service(e).lift || service(e).mineRestUntil !== undefined) continue
      if (w.rules.units[e.type]!.movement === 'air') {
        this.air.add(pointKey(w, p))
        if (landedEmplacement(w.rules, e)) this.ground.add(pointKey(w, p))
        continue
      }
      const next = e.parts.motor.next
      if (next) this.claim(e, routeKey(w.rules.map.width, w.rules.map.height, next))
      if (d.group === 'infantry' || d.group === 'vehicle' || d.group === 'naval') this.put(e, p)
      else {
        const bay = tagged(w.rules, e.type, 'depot') ? repairBay(p, d) : null
        // Fully solid foundations have no special movement slots. Write
        // their cells in footprint order without allocating a point per tile.
        const mine = !!d.worker && !!w.rules.strategy?.timing?.slaveMiner
        if (!bay && !d.exit && !mine && d.solidRows === d.width) {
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
            (mine && mineDoor(p, d, at)) ||
            (bay && (driveable(p, d, at) || same(bay, at))) ||
            (d.exit && infantryDoor(d)) ||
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
  // A death animation may finish after a vehicle or another infantryman
  // has taken the old cell. Check occupancy again just before spawning.
  spawnSlot(p: Point, owner: number, preferred: number) {
    const w = this.w,
      key = routeKey(w.rules.map.width, w.rules.map.height, p)
    if (this.aprons.has(key) || this.driveways.has(key)) return 0
    const list = this.small.get(key)
    if (!list) return this.ground.has(key) ? 0 : preferred
    if (
      list.length >= slots.length ||
      list.some((a) => a.owner !== owner || spec(w, a).group !== 'infantry')
    )
      return 0
    return this.infantrySlot(p, preferred)
  }
  put(e: Actor, p: Point) {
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
    const mine =
      infantry &&
      s.factory &&
      tagged(w.rules, e.type, 'worker') &&
      s.mission?.kind === 'gather' &&
      !s.mission.returning
        ? s.factory
        : 0
    const boxes = mayCollect(w, e.owner) ? undefined : w.globals.economy!.crates
    if (!boxes && !infantry && !crusher && !leaving && !entering) return this.ground
    // Most checks concern just one cached step and its two corners.
    // Enumerate the full mask only when a new path is actually needed.
    const { ground, small, aprons, driveways } = this
    function blocked(k: number) {
      if (boxes?.[k]) return true
      if (infantry && aprons.has(k)) return true
      if (!ground.has(k)) return false
      const site = driveways.get(k)
      const list = small.get(k)
      if (site !== undefined && site === mine)
        return (
          !!list &&
          (list.length >= slots.length ||
            list.some((a) => a.owner !== e.owner || service(a).factory !== site))
        )
      if (site !== undefined) return (site !== leaving && site !== entering) || !!list
      if (!list) return true
      if (
        infantry &&
        list.length < slots.length &&
        list.every((r) => r.owner === e.owner && spec(w, r).group === 'infantry')
      )
        return false
      return !crusher || !list.every((r) => crushable(w, e, r))
    }
    const host = mine ? w.get(mine) : undefined
    const west =
      host && spec(w, host).worker === e.type && spec(w, host).width === 2 && spec(w, host).height === 2
        ? pointKey(w, position(host))
        : -1
    return {
      ...(west >= 0 ? { permitCorner: (k: number) => k === west || k === west + w.rules.map.width } : {}),
      has: blocked,
      *[Symbol.iterator]() {
        for (const key of ground) if (blocked(key)) yield key
        if (boxes)
          for (const key in boxes) if (!ground.has(+key) && !(infantry && aprons.has(+key))) yield +key
        if (infantry) for (const key of aprons) if (!ground.has(key)) yield key
      },
    }
  }
  infantrySlot(next: Point, preferred: number, worker?: Actor) {
    const { width, height } = this.w.rules.map
    const list = this.small.get(routeKey(width, height, next))
    if (worker) {
      // A returning worker and a new shift can cross on a single cell.
      // Book the destination slot when a stride starts. The departure
      // cell is no longer a standing position once its occupant moves.
      let reserved = 0
      for (const a of list ?? [])
        if (!a.parts.motor.next && service(a).mineRestUntil === undefined)
          reserved |= 1 << service(a).subcell
      for (const p of ring(next)) {
        const agents = this.small.get(routeKey(width, height, p))
        if (!agents) continue
        for (const a of agents)
          if (a !== worker && a.parts.motor.next && same(a.parts.motor.next, next)) {
            const s = service(a)
            reserved |= 1 << (s.walk?.slot || s.subcell)
          }
      }
      const choices = preferred === 3 ? [3, 4, 2] : preferred === 4 ? [4, 2, 3] : slots
      return choices.find((k) => !(reserved & (1 << k))) ?? preferred
    }
    if (!list) return preferred
    const available = (slot: number) => !list.some((a) => service(a).subcell === slot)
    return available(preferred) ? preferred : (slots.find(available) ?? preferred)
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
      const s = service(e)
      const slot = s.walk?.slot
      s.subcell =
        slot && !survivors.some((a) => service(a).subcell === slot)
          ? slot
          : (slots.find((n) => !survivors.some((a) => service(a).subcell === n)) ?? 2)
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
  const leptons = Math.floor(Math.sqrt(distanceSquared(p, next)) / 100)
  occupation.move(e, { ...next })
  if (e.parts.control.controller !== null) e.parts.control.warped = true
  service(e).disabledUntil = w.tick + chronoRecovery(w.rules.strategy!, leptons)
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
