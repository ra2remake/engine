import type { CellMask } from './cell-mask.js'
import { infantryDoor } from './foundation.js'
import { mayCollect } from './crates.js'
import { routeKey } from './layers.js'
import { chronoRecovery } from './timing.js'
import { paddedKey, type Obstacles } from './path.js'
import { driveable, repairBay, mineDoor } from './foundation.js'
import { allied } from './model.js'
import type { GameWorld, Actor, Point } from './model.js'
import { same, position, terrainSpeed, stop, CELL, distanceSquared } from './model.js'
import {
  surface,
  level,
  landedEmplacement,
  brokenDeck,
  groundMask,
  facilities,
  hasFoundation,
  intactObstacle,
  lightWall,
  footprint,
  pointKey,
  service,
  spec,
  tagged,
  ring,
} from './base.js'
import { damageObstacle } from './walls.js'
import { movingCenter } from './travel.js'
import { injure, effect } from './combat.js'

const slots = [2, 4, 3]
// Terrain obstacles do not normally have a crushable wall overlay. Only
// the latter need a per-vehicle check, even on a map with thousands of trees.
const crushableWalls = new WeakMap<GameWorld['rules'], number[]>()
function lightObstacles(w: GameWorld) {
  let keys = crushableWalls.get(w.rules)
  if (!keys) {
    keys = Object.keys(w.rules.map.match!.obstacles)
      .map(Number)
      .filter((k) => lightWall(w, k))
    if (Object.isFrozen(w.rules)) crushableWalls.set(w.rules, keys)
  }
  return keys
}
function driveway(p: Point, d: ReturnType<typeof spec>, at: Point, bay: Point | null, mine: boolean) {
  return (
    (mine && mineDoor(p, d, at)) ||
    (bay && (driveable(p, d, at) || same(bay, at))) ||
    (d.exit && infantryDoor(d)) ||
    (d.exit && d.producers.includes('vehicle') && driveable(p, d, at))
  )
}

// Single surface cell query for unloading. Match Occupation.ground without
// building a movement table, claim lists or infantry slots for the whole map.
export function groundOccupied(w: GameWorld, at: Point) {
  const key = pointKey(w, at)
  if (
    intactObstacle(w, key) ||
    (w.globals.economy!.bridgeDamage[key]! >= w.rules.strategy!.bridgeStrength &&
      !w.rules.map.match?.underDeck?.[key])
  )
    return true
  const { maxWidth, maxHeight } = facilities(w)
  const left = at.x - maxWidth,
    top = at.y - maxHeight
  for (const e of w.roster()) {
    const p = position(e)
    if (
      p.x > at.x ||
      p.x <= left ||
      p.y > at.y ||
      p.y <= top ||
      e.parts.missile ||
      service(e).lift ||
      service(e).mineRestUntil !== undefined
    )
      continue
    if (w.rules.units[e.type]!.movement === 'air') {
      if (same(p, at) && landedEmplacement(w.rules, e)) return true
      continue
    }
    const d = spec(w, e)
    if (d.group === 'infantry' || d.group === 'vehicle' || d.group === 'naval') {
      if (!p.under && same(p, at)) return true
      continue
    }
    if (at.x >= p.x + d.width || at.y >= p.y + d.height) continue
    if (!driveable(p, d, at)) return true
    const bay = tagged(w.rules, e.type, 'depot') ? repairBay(p, d) : null
    if (driveway(p, d, at, bay, !!d.worker && !!w.rules.strategy?.timing?.slaveMiner)) return true
  }
  return false
}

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
// Structure entrances are immutable until the actual site list changes.
// A unit spawning elsewhere should not require rebuilding every factory.
// Compare positions and active membership, not just ids or roster identity.
function present(e: Actor) {
  return !e.parts.missile && !service(e).lift && service(e).mineRestUntil === undefined
}
function layout(w: GameWorld, sites: readonly Actor[]) {
  const aprons = new Set<number>(),
    depots = new Set<number>(),
    roofs = new Map<number, { id: number; height: number }>(),
    driveways = new Map<number, number>()
  const entries: { id: number; type: string; x: number; y: number }[] = []
  const cells: number[] = []
  for (const e of sites) {
    if (!present(e)) continue
    const p = position(e),
      d = spec(w, e)
    const bay = tagged(w.rules, e.type, 'depot') ? repairBay(p, d) : null
    const mine = !!d.worker && !!w.rules.strategy?.timing?.slaveMiner
    if (bay) depots.add(e.id)
    const roof = d.roofHeight && { id: e.id, height: d.roofHeight * 104 }
    for (const at of footprint(p, d)) {
      const k = pointKey(w, at)
      if (roof) roofs.set(k, roof)
      if (driveway(p, d, at, bay, mine)) driveways.set(k, e.id)
      else if (driveable(p, d, at)) {
        aprons.add(k)
        continue
      }
      cells.push(k)
    }
    entries.push({ id: e.id, type: e.type, x: p.x, y: p.y })
  }
  return { aprons, depots, driveways, entries, cells, roofs }
}
const layouts = new WeakMap<GameWorld, ReturnType<typeof layout>>()
function foundationLayout(w: GameWorld, roster: readonly Actor[]) {
  // A worker docking query can pass just a small part of the map.
  if (roster !== w.roster() || !Object.isFrozen(w.rules))
    return layout(
      w,
      roster.filter((e) => hasFoundation(w, e)),
    )
  const sites = facilities(w).foundations
  const before = layouts.get(w)
  if (before) {
    let i = 0
    for (const e of sites) {
      if (!present(e)) continue
      const item = before.entries[i++],
        p = position(e)
      if (!item || item.id !== e.id || item.type !== e.type || item.x !== p.x || item.y !== p.y) {
        i = -1
        break
      }
    }
    if (i === before.entries.length) return before
  }
  const next = layout(w, sites)
  layouts.set(w, next)
  return next
}

// Aircraft keep their height relative to their current cell. Read the
// next obstacle in that same coordinate system, including bridges and
// cliffs. The open factory roof is ignored only while leaving the bay.
export function flightSurface(w: GameWorld) {
  const { roofs } = foundationLayout(w, w.roster())
  const floor = surface(w)
  const { width, height, levels } = floor.map
  const site = (p: Point) =>
    p.x >= 0 && p.y >= 0 && p.x < width && p.y < height ? roofs.get(p.y * width + p.x) : undefined
  const roof = (p: Point, open?: number) => {
    const item = site(p)
    return item && item.id !== open ? item.height : 0
  }
  const rise = (from: Point, to: Point) => (levels ? (level(floor, to) - level(floor, from)) * 104 : 0)
  function clearance(from: Point, to: Point, open?: number) {
    const ledge = rise(from, to)
    const here = roof(from, open)
    const ahead = roof(to, open)
    // Start climbing before crossing a ledge. Ease down over the last
    // half of a roof or plateau, then descend towards the lower surface.
    return Math.max(ledge + ahead, Math.floor((here + ledge) / 2))
  }
  function cross(e: Actor, next: Point) {
    const s = service(e),
      f = s.flight!
    f.height = Math.max(1, f.height - rise(position(e), next))
    if (f.departing && site(next)?.id !== s.factory) delete f.departing
  }
  return { width, height, roof, cross, clearance }
}
// This table exists only for the movement phase. Ground and aircraft layers
// are independent; the next mover sees reservations made by earlier actors.
export class Occupation {
  // Vehicles can use an apron. Infantry still reserve their three
  // subcells only on normal terrain, outside every foundation.
  readonly aprons: ReadonlySet<number>
  // Ground cells inside driveways are closed to through traffic. A
  // particular exit/service order grants access to just its host's cells.
  private readonly driveways: ReadonlyMap<number, number>
  private readonly depots: ReadonlySet<number>
  readonly ground: CellMask
  readonly gaps: readonly number[]
  // On a long search nearly every queried cell is empty. Share one
  // conservative bitset across the movers in this phase. Additions are
  // immediate. A stale bit after a removal just triggers the exact test
  // for slots, crushing, driveways and the individual unit's permissions.
  private occupiedBits?: Uint32Array
  private markOccupied(key: number) {
    const k = paddedKey(this.w.rules.map.width, key)
    this.occupiedBits![k >>> 5]! |= 1 << (k & 31)
  }
  private candidates(boxes: object | undefined) {
    if (!this.occupiedBits) {
      const { width, height } = this.w.rules.map
      this.occupiedBits = this.ground.padded(width, height)
      for (const key of this.aprons) this.markOccupied(key)
    }
    if (boxes) for (const key in boxes) this.markOccupied(Number(key))
    return this.occupiedBits
  }
  // A second, smaller set of *certain* blockers is worth building only
  // for long detours. Exclude every cell with mover-specific permissions.
  // Remove a certainty as soon as a unit uses the cell, never add one
  // during the phase. The ordinary reservation lookup remains authoritative.
  private fixedBits?: Uint32Array
  private variable(key: number) {
    const k = paddedKey(this.w.rules.map.width, key)
    this.fixedBits![k >>> 5]! &= ~(1 << (k & 31))
  }
  private barriers() {
    if (!this.fixedBits) {
      const { width, height } = this.w.rules.map
      this.fixedBits = this.ground.padded(width, height)
      for (const key of this.small.keys()) this.variable(key)
      for (const key of this.driveways.keys()) this.variable(key)
      for (const key of lightObstacles(this.w)) this.variable(key)
    }
    return this.fixedBits
  }
  private occupy(key: number) {
    if (this.fixedBits) this.variable(key)
    this.ground.add(key)
    if (this.occupiedBits) this.markOccupied(key)
  }
  readonly air = new Set<number>()
  // Only continuous balloon flight can cross a reserved cell. Other
  // movers still see the slot as occupied until the last aircraft leaves.
  private overflights?: Map<number, number>
  private putAircraft(key: number) {
    if (this.air.has(key)) {
      const group = (this.overflights ??= new Map())
      group.set(key, (group.get(key) ?? 0) + 1)
    } else this.air.add(key)
  }
  readonly small = new Map<number, Actor[]>()
  // Ordinary attack-movers of the same owner and type have identical
  // reservation rules until somebody moves. Never share a private exit,
  // service bay or worker's gate.
  private readonly groups = new Map<string, object>()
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
  constructor(
    readonly w: GameWorld,
    roster = w.roster(),
  ) {
    const gaps = brokenDeck(w)
    this.gaps = gaps.filter((k) => !w.rules.map.match?.underDeck?.[k])
    this.ground = groundMask(w, gaps)
    const base = foundationLayout(w, roster)
    this.aprons = base.aprons
    this.driveways = base.driveways
    this.depots = base.depots
    for (const k of base.cells) this.ground.add(k)
    for (const e of roster) {
      const p = position(e),
        d = spec(w, e)
      if (!present(e)) continue
      if (w.rules.units[e.type]!.movement === 'air') {
        this.putAircraft(pointKey(w, p))
        if (landedEmplacement(w.rules, e)) this.occupy(pointKey(w, p))
        continue
      }
      const next = e.parts.motor.next
      if (next) this.claim(e, routeKey(w.rules.map.width, w.rules.map.height, next))
      if (d.group === 'infantry' || d.group === 'vehicle' || d.group === 'naval') this.put(e, p)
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
    if (this.groups.size) this.groups.clear()
    const key = routeKey(this.w.rules.map.width, this.w.rules.map.height, p),
      list = this.small.get(key)
    // Most occupied cells hold one unit. Do not allocate a growable
    // backing store for every such cell at the start of every tick.
    if (list) list.push(e)
    else this.small.set(key, [e])
    this.occupy(key)
  }
  // If two moving vehicles repeatedly replan into each other's next cell
  // only the lower priority one yields. Stable IDs break the symmetry.
  yieldTo(e: Actor, key: number) {
    return this.small.get(key)?.some((other) => other.id < e.id && other.parts.order.kind === 'move')
  }
  // A cached stride often crosses only empty terrain. Any possible
  // reservation still goes through the mover-specific checks below.
  vacant(key: number, air: boolean) {
    return air
      ? !this.air.has(key)
      : !this.ground.has(key) && !this.aprons.has(key) && !this.w.globals.economy!.crates[key]
  }
  obstacles(e: Actor, formation = false): Obstacles {
    const w = this.w
    if (w.rules.units[e.type]!.movement === 'air') return this.air
    const vehicle = spec(w, e).group === 'vehicle',
      infantry = spec(w, e).group === 'infantry',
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
    if (!boxes && !vehicle && !infantry && !crusher && !leaving && !entering) return this.ground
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
      if (!list) return !(vehicle && lightWall(w, k) && intactObstacle(w, k))
      if (
        infantry &&
        list.length < slots.length &&
        list.every((r) => r.owner === e.owner && spec(w, r).group === 'infantry')
      )
        return false
      return (
        !crusher ||
        !list.every(
          (r) =>
            crushable(w, e, r) &&
            (spec(w, r).group !== 'vehicle' ||
              distanceSquared(position(r), movingCenter(w, r)) <= (CELL / 4) ** 2),
        )
      )
    }
    const host = mine ? w.get(mine) : undefined
    const west =
      host && spec(w, host).worker === e.type && spec(w, host).width === 2 && spec(w, host).height === 2
        ? pointKey(w, position(host))
        : -1
    let group: object | undefined
    if ((formation || s.mission?.kind === 'advance') && !leaving && !entering && !mine) {
      const key = e.owner + ':' + e.type
      group = this.groups.get(key)
      if (!group) this.groups.set(key, (group = {}))
    }
    return {
      group,
      candidates: () => this.candidates(boxes),
      barriers: () => this.barriers(),
      preferLookup: ground.size > 1024,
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
    this.groups.clear()
    const w = this.w,
      p = position(e),
      { width, height } = w.rules.map,
      prev = routeKey(width, height, p),
      key = routeKey(width, height, next)
    if (w.rules.units[e.type]!.movement === 'air') {
      const extra = this.overflights?.get(prev) ?? 0
      if (extra > 1) this.overflights!.set(prev, extra - 1)
      else if (extra) this.overflights!.delete(prev)
      else this.air.delete(prev)
      this.putAircraft(key)
      e.parts.position = next
      return
    }
    if (!next.under && lightWall(w, key) && spec(w, e).group === 'vehicle') {
      const wall = w.rules.map.match!.obstacles[key]!
      damageObstacle(w, next, w.rules.units[wall]!.hp, e.id, false)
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
      if (!this.driveways.has(prev)) {
        this.ground.delete(prev)
        if (this.fixedBits) this.variable(prev)
      }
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
    else this.occupy(key)
    e.parts.position = next
  }
}

// A returning worker usually needs just a handful of cells around its
// mine. Include any foundation crossing the edge, as well as the worker's
// own tile (which determines exit permissions). Fall back to the entire
// table on the first query outside this rectangle. Neither table survives
// this docking decision, so a later worker always sees the current slots.
export function dockingObstacles(w: GameWorld, worker: Actor, mine: Actor) {
  const roster = w.roster()
  if (roster.length < 128) return new Occupation(w).obstacles(worker)
  const from = position(worker),
    to = position(mine),
    d = spec(w, mine)
  const left = Math.min(from.x, to.x) - 4,
    top = Math.min(from.y, to.y) - 4,
    right = Math.max(from.x, to.x + d.width - 1) + 4,
    bottom = Math.max(from.y, to.y + d.height - 1) + 4
  const local = roster.filter((e) => {
    const at = position(e)
    if (at.x > right || at.y > bottom) return false
    if (at.x >= left && at.y >= top) return true
    const shape = spec(w, e)
    return at.x + shape.width > left && at.y + shape.height > top
  })
  const near = new Occupation(w, local).obstacles(worker)
  const { width, height } = w.rules.map
  let full: Obstacles | undefined
  return {
    has(key: number) {
      if (full) return full.has(key)
      const x = key % width,
        y = Math.floor(key / width) % height
      if (x >= left && x <= right && y >= top && y <= bottom) return near.has(key)
      full = new Occupation(w).obstacles(worker)
      return full.has(key)
    },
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
