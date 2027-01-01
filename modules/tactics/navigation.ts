import { cover, groundRange, type GroundShot } from './fire-line.js'
import { airbornePosition, movingDistance } from './trajectory.js'
import { movingCenter } from './travel.js'
import { collectSupplies } from './environment.js'
import { bendHull, bendTrack, nextBend } from './drive.js'
import { detach } from './combat.js'
import {
  advanceDeployment,
  changeDeployment,
  hover,
  flightStride,
  holdFlight,
  hoverStride,
  settleFlight,
  steerJet,
  steerOverBuilding,
} from './flight.js'
import { flyFighter } from './fighter.js'
import { advanceFlyby, redirectStrike } from './flyby.js'
import { advanceWing } from './wing-flight.js'
import { prone, crawlSpeed } from './infantry.js'
import { infantryOffset, standingPoint, walkStep } from './walking.js'
import { routeKey, routePoint } from './layers.js'
import { pursuesSpy } from './disguise.js'
import { onRamp, onVehicleRamp } from './factory.js'
import { trained } from './veterancy.js'
import { allied } from './model.js'
import { Occupation, flightSurface, jump } from './occupation.js'
import { landingCell } from './transport.js'
import type { Command } from '../../packages/contracts/protocol.js'
import type { System } from '../../packages/simulation/world.js'
import type { Actor, GameWorld, Point, Tactics } from './model.js'
import {
  CELL,
  DIAGONAL,
  facing,
  position,
  same,
  stop,
  leaveRoof,
  haltForAttack,
  distanceSquared,
  terrainSpeed,
} from './model.js'
import {
  surface,
  airborneBalloon,
  sameLayer,
  intactObstacle,
  lightWall,
  brokenDeck,
  center,
  level,
  nearActor,
  building,
  pointKey,
  ring,
  service,
  facilities,
  spec,
  tagged,
} from './base.js'
import type { LandingSearch, Obstacles } from './path.js'
import {
  approachRegions,
  connectedTo,
  canApproach,
  findPath,
  partition,
  stepCost,
  reachable,
} from './path.js'
import { canCharge } from './interaction.js'
import {
  rescueGrapple,
  attackAllowed,
  canSee,
  bombardWeapon,
  weaponChoice,
  targetDistanceSquared,
} from './targeting.js'
import { navigate } from './harvest.js'
import { owned, point, packYard } from './production.js'

// Correct blocked ground clicks before committing a mission. Keep ordinary
// clicks cheap and leave moving obstacles to the reservation system.
// Consecutive ground moves change orders, never occupancy. Check every
// player's sequence so a command in between (e.g. a build, sell or
// deployment) ends reuse. Only the physical layout crosses player turns.
interface MoveGroup {
  owner: number
  tick: number
  sequence: Record<number, number>
  space: Occupation
  regions: Map<string, ReturnType<typeof approachRegions>>
}
const moves = new WeakMap<GameWorld, MoveGroup>()
function approachTest(w: GameWorld, e: Actor, c: Command, search: LandingSearch) {
  const from = position(e),
    origin = pointKey(w, from),
    move = w.rules.units[e.type]!.movement,
    rules = surface(w)
  const jump = tagged(w.rules, e.type, 'chronojump')
  function single(occupied: Set<number>) {
    occupied.delete(origin)
    return jump
      ? (p: Point) => terrainSpeed(rules, move, p) && !occupied.has(pointKey(w, p))
      : connectedTo(rules, move, [from], occupied)
  }
  if (move === 'air' || (c.type !== 'order:move' && c.type !== 'order:advance'))
    return single(new Set(new Occupation(w).obstacles(e)))
  let group = moves.get(w)
  if (
    !group ||
    group.tick !== w.tick ||
    w.state.players.some((id) => group!.sequence[id] !== w.state.sequence[id])
  ) {
    group = {
      owner: c.playerId,
      tick: w.tick,
      sequence: { ...w.state.sequence },
      space: new Occupation(w),
      regions: new Map(),
    }
    moves.set(w, group)
  } else if (group.owner !== c.playerId) {
    // Infantry slots, crushing and crate pickup depend on the new owner.
    group.owner = c.playerId
    group.regions.clear()
  }
  group.sequence[c.playerId] = c.sequence
  const blocked = group.space.obstacles(e, true)
  // Ramps, repair bays and the worker's own mine have private permissions.
  if (jump || (!blocked.group && blocked !== group.space.ground)) return single(new Set(blocked))
  let regions = group.regions.get(e.type)
  if (regions === undefined) {
    regions = approachRegions(rules, move, blocked, search.at)
    group.regions.set(e.type, regions)
  }
  return regions ? regions(from, search) : single(new Set(blocked))
}
function destination(w: GameWorld, e: Actor, c: Command) {
  const at = point(w, c)
  if (!at) return null
  const move = w.rules.units[e.type]!.movement
  const key = pointKey(w, at)
  if (w.rules.map.match!.underDeck?.[key] && move !== 'air') {
    const floor = surface(w)
    const below = sameLayer(floor, position(e), at)
    if (
      below.under &&
      terrainSpeed(floor, move, below) &&
      (!terrainSpeed(floor, move, at) || terrainSpeed(floor, 'marine', position(e)))
    )
      return below
  }
  if (
    move === 'air' &&
    spec(w, e).jumpjet &&
    tagged(w.rules, e.type, 'transport') &&
    !same(at, position(e)) &&
    terrainSpeed(surface(w), 'air', at) &&
    terrainSpeed(surface(w), 'track', at)
  )
    return landingCell(w, e, at, new Occupation(w)) ?? at
  // Shore tiles can carry a hovercraft, but not its passengers. When a
  // beach or a blocked landing is clicked, prefer a free land tile to a
  // shorter path ending in the water. Do not cross disconnected cliffs.
  if (
    tagged(w.rules, e.type, 'heavytransport') &&
    tagged(w.rules, e.type, 'amphibious') &&
    terrainSpeed(surface(w), 'marine', position(e)) &&
    !terrainSpeed(surface(w), 'marine', at)
  ) {
    const terrain = surface(w)
    const occupied = new Set(new Occupation(w).obstacles(e))
    occupied.delete(pointKey(w, position(e)))
    const land = (p: Point) =>
      terrainSpeed(terrain, 'track', p) && terrainSpeed(terrain, move, p) && !occupied.has(pointKey(w, p))
    if (!land(at) || !reachable(terrain, move)(position(e), at)) {
      const connected = connectedTo(terrain, move, [position(e)], occupied)
      for (let n = 1; n <= 3; n++) {
        const beach = [...ring(at, 1, 1, n)]
          .filter((p) => land(p) && connected(p))
          .sort((a, b) => distanceSquared(a, at) - distanceSquared(b, at))[0]
        if (beach) return beach
      }
    }
  }
  if (
    terrainSpeed(surface(w), move, at) &&
    (move === 'air' ||
      ((!intactObstacle(w, key) || (spec(w, e).group === 'vehicle' && lightWall(w, key))) &&
        !(
          w.rules.map.match!.bridges[key] &&
          !w.rules.map.match!.underDeck?.[key] &&
          brokenDeck(w).includes(key)
        )))
  )
    return at
  const from = position(e)
  const search = { at, first: 1, last: Math.max(w.rules.map.width, w.rules.map.height) - 1 }
  const valid = approachTest(w, e, c, search)
  let best: Point | null = null,
    distance = Infinity,
    approach = Infinity
  for (let radius = search.first; radius <= search.last && (radius * CELL) ** 2 <= distance; radius++) {
    for (const p of ring(at, 1, 1, radius)) {
      const d = distanceSquared(at, p),
        a = distanceSquared(from, p)
      if (d > distance || (d === distance && a >= approach) || !valid(p)) continue
      best = p
      distance = d
      approach = a
    }
  }
  return best
}
function order(w: GameWorld, c: Command) {
  const e = owned(w, c)
  if (!e) return 'INVALID_ACTOR'
  const def = w.rules.units[e.type]!,
    s = service(e)
  if (
    (c.type === 'order:move' || c.type === 'order:advance' || c.type === 'order:follow') &&
    s.disabledUntil > w.tick &&
    tagged(w.rules, e.type, 'chronojump')
  )
    return 'PHASING'
  if (s.mission?.kind === 'exit' && onRamp(w, e)) {
    if (c.type === 'order:stop') {
      s.mission.rally = null
      return null
    }
    if (c.type !== 'order:move') return 'EXIT_BLOCKED'
    const goal = destination(w, e, c)
    if (!goal || !terrainSpeed(surface(w), def.movement, goal)) return 'INVALID_DESTINATION'
    s.mission.rally = goal
    return null
  }
  if (c.type === 'order:move' && (tagged(w.rules, e.type, 'yard') || (spec(w, e).worker && !def.speed))) {
    const target = point(w, c)
    return target ? packYard(w, e, target) : 'INVALID_DESTINATION'
  }
  if (
    (c.type === 'order:attack' || c.type === 'order:bombard') &&
    tagged(w.rules, e.type, 'airport-bound') &&
    spec(w, e).ammo &&
    (!s.ammo || (s.ammo === 1 && s.flight?.fighter?.release !== undefined))
  )
    return 'NO_AMMO'
  if (c.type === 'order:bombard') {
    const at = point(w, c),
      choice = at && bombardWeapon(w, e, at)
    if (!at) return 'INVALID_TARGET'
    if (!choice) return 'NO_WEAPON'
    const dist = distanceSquared(center(w.rules, e), at)
    if (dist < choice.meta.minimum ** 2 || ((!def.speed || s.deployed) && dist > choice.range ** 2))
      return 'OUT_OF_RANGE'
    const obstacle = c.payload.obstacle === true && !!w.rules.map.match!.obstacles[pointKey(w, at)]
    if (
      e.parts.order.kind === 'bombard' &&
      same(e.parts.order.destination, at) &&
      !!e.parts.order.obstacle === obstacle
    )
      return null
    haltForAttack(e)
    s.blocked = 0
    s.mission = null
    e.parts.order = { kind: 'bombard', destination: at, ...(obstacle ? { obstacle: true } : {}) }
  } else if (c.type === 'order:attack') {
    const id = c.payload.target,
      target = typeof id === 'number' ? w.get(id) : null
    const force =
      c.payload.force === true ||
      !!(target && tagged(w.rules, e.type, 'saboteur') && allied(w.rules, target.owner, e.owner))
    if (
      !target ||
      target.id === e.id ||
      (!force &&
        allied(w.rules, target.owner, e.owner) &&
        !canCharge(w.rules, e, target) &&
        !rescueGrapple(w, e, target)) ||
      !canSee(w, e.owner, target, undefined, undefined, force)
    )
      return 'INVALID_TARGET'
    const choice = weaponChoice(w, e, target)
    if (!choice || (target.owner === e.owner && choice.weapon.mode === 'control')) return 'NO_WEAPON'
    const previous = e.parts.order
    if (previous.kind === 'attack' && previous.target === target.id) {
      if (!s.automatic && !s.mission && !!previous.force === force) return null
    } else haltForAttack(e)
    s.mission = null
    s.automatic = false
    s.blocked = 0
    e.parts.order = { kind: 'attack', target: target.id, ...(force ? { force: true } : {}) }
    if (s.designation && choice.meta.effect === 'airstrike') redirectStrike(w, e, target)
  } else if (c.type === 'order:follow') {
    const id = c.payload.target
    const target = typeof id === 'number' ? w.get(id) : undefined
    if (!def.speed || !target || e.id === target.id || !canSee(w, e.owner, target))
      return 'INVALID_TARGET'
    if (s.mission?.kind === 'escort' && s.mission.target === target.id) return null
    haltForAttack(e)
    if (s.deployed && w.rules.strategy!.timing) changeDeployment(s, spec(w, e), w.tick, true)
    s.deployed = false
    s.blocked = 0
    s.mission = { kind: 'escort', target: target.id }
  } else if (c.type === 'order:guard') {
    haltForAttack(e)
    s.mission = null
    s.guard = true
    s.scanAfter = w.tick
    s.blocked = 0
  } else if (c.type === 'order:stop') {
    haltForAttack(e)
    s.mission = null
    s.blocked = 0
    delete s.oreTarget
    s.scanAfter = w.tick + w.rules.tickRate
  } else {
    const at = def.speed && destination(w, e, c)
    if (!at) return 'INVALID_DESTINATION'
    const advance = c.type === 'order:advance' && !spec(w, e).preventAttackMove
    if (
      advance
        ? s.mission?.kind === 'advance' && same(s.mission.target, at)
        : !s.mission && e.parts.order.kind === 'move' && same(e.parts.order.destination, at)
    )
      return null
    if (s.deployed && w.rules.strategy!.timing) changeDeployment(s, spec(w, e), w.tick, true)
    s.deployed = false
    s.blocked = 0
    delete s.oreTarget
    s.mission = advance ? { kind: 'advance', target: at } : null
    navigate(e, at)
    if (tagged(w.rules, e.type, 'opportunity')) s.scanAfter = w.tick
  }
  return null
}
// Stable quarter-cell spacing keeps the bombers visible without moving
// their bomb racks outside the fuse area of a one-cell target.
const roofOffsets = [
  [0, 0],
  [-64, 0],
  [64, 0],
  [0, -64],
  [0, 64],
  [-64, 64],
  [64, -64],
  [-64, -64],
  [64, 64],
] as const
// A direct attack can be in geometric range at the foot of an impassable
// cliff. Search for a reachable firing position, not for the victim's cell.
// Stay on the detour when following the ramp temporarily increases distance.
function approachShot(w: GameWorld, e: Actor, at: Point, choice: GroundShot) {
  const from = position(e)
  const { range, meta } = choice
  if (choice.air || (!meta.subjectToCliffs && !meta.subjectToWalls)) return
  const near = distanceSquared(from, at) <= range ** 2
  if (!near && !service(e).goal.endsWith(':fire')) return
  if (near && cover(w, from, at, choice) !== 'blocked') return
  const rules = surface(w)
  const flat = range - groundRange(rules, from, at, 0, meta)
  const connected = reachable(rules, rules.units[e.type]!.movement)
  return {
    at,
    range: flat + (meta.subjectToElevation && rules.map.levels ? 2 * CELL : 0),
    accepts: (p: Point) => {
      const d = distanceSquared(p, at)
      return (
        d >= meta.minimum ** 2 &&
        d <= groundRange(rules, p, at, flat, meta) ** 2 &&
        connected(from, p) &&
        cover(w, p, at, choice) !== 'blocked'
      )
    },
  }
}
type Destination = {
  at: Point
  range: number
  accepts?: (cell: Point) => boolean
  back?: boolean
  shift?: boolean
  drop?: number
  roof?: Actor
  drain?: boolean
}
function goal(w: GameWorld, e: Actor): Destination | undefined {
  const o = e.parts.order
  if (o.kind === 'bombard') {
    const choice = bombardWeapon(w, e, o.destination)
    if (!choice || service(e).blocked >= 4) {
      stop(e)
      return
    }
    const approach = approachShot(w, e, o.destination, choice)
    if (approach) return approach
    return {
      at: o.destination,
      range: choice.meta.vertical ? 0 : choice.range,
      drop: choice.meta.vertical ? choice.range : 0,
    }
  }
  if (o.kind === 'move') return { at: o.destination, range: 0 }
  if (o.kind !== 'attack') return
  const target = w.get(o.target),
    choice = target && weaponChoice(w, e, target)
  if (!target || !attackAllowed(w, e, target) || !choice) {
    stop(e)
    return
  }
  const from = center(w.rules, e),
    at = nearActor(w, from, target)
  if (choice.meta.effect === 'drain' && w.rules.strategy!.timing && spec(w, e).jumpjet)
    return { at, range: 0, roof: target, drain: true }
  if (
    choice.meta.vertical &&
    (service(e).flight || !service(e).automatic || distanceSquared(from, at) > choice.range ** 2)
  ) {
    // Release starts near the foundation, but the final hovering position
    // is its exact centre. Stopping on the first corner clips large hits.
    if (w.rules.strategy!.timing && spec(w, e).jumpjet && building(spec(w, target)))
      return { at, range: 0, roof: target }
    return { at, range: 0, drop: choice.range }
  }
  // A strafing plane continues toward the target while dropping its load.
  if (service(e).wing && service(e).burst && choice.meta.strafeSalvos)
    return { at, range: Math.max(CELL, choice.meta.minimum) }
  const walk = service(e).walk
  const distance = targetDistanceSquared(w, from, target, at)
  const approach = approachShot(w, e, at, choice)
  if (approach) {
    const s = service(e)
    if (s.automatic && !s.guard && s.mission?.kind !== 'advance') {
      stop(e)
      return
    }
    return approach
  }
  let range = choice.range
  const halt = service(e).halt
  if (halt && spec(w, e).driveSteps && w.rules.strategy?.timing) {
    const current = movingCenter(w, e)
    const actual = choice.air
      ? targetDistanceSquared(w, current, target, at)
      : movingDistance(current, at, !!choice.meta.cellRangefinding) ** 2
    if (actual <= range ** 2) return
    // The reserved cell may still be in range when its vehicle has
    // driven too far away. Back up along the partial edge until it can fire.
    if (distance <= range ** 2) return { at, range, back: true }
  }
  if (
    walk &&
    walk.slot &&
    !choice.meta.cellRangefinding &&
    !service(e).halt &&
    !building(spec(w, target))
  ) {
    if (!e.parts.motor.next && distanceSquared(standingPoint(from, walk), at) <= range ** 2) return
    if (distance <= range ** 2) {
      // A trooper on the far side of the final cell must finish one
      // more step. In melee the adjacent cell can be the last free one.
      if (distance === CELL ** 2 && !e.parts.motor.next) return { at, range, shift: true }
      range = Math.max(CELL, Math.floor(Math.sqrt(distance)) - 1)
    }
  }
  if (distance <= range ** 2) return
  if (
    service(e).automatic &&
    e.owner &&
    target.owner &&
    !service(e).guard &&
    service(e).mission?.kind !== 'advance' &&
    !pursuesSpy(w.rules, e, target)
  ) {
    stop(e)
    return
  }
  return { at, range }
}

// A queue outside a refinery can stretch past the nearest passing place.
// Remove one truck from the obstacle mask, then park it only if doing so
// really clears the route (including the sides of diagonal steps).
function passMiner(w: GameWorld, e: Actor, to: Point, cells: Occupation, occupied: Obstacles) {
  const from = position(e),
    map = surface(w),
    movement = w.rules.units[e.type]!.movement
  if (from.under) return false
  const distance = (p: Point) => Math.max(Math.abs(p.x - from.x), Math.abs(p.y - from.y))
  const candidates: Actor[] = []
  for (const list of cells.small.values()) {
    const other = list[0]!
    if (
      other === e ||
      other.owner !== e.owner ||
      position(other).under ||
      distance(position(other)) > 12 ||
      other.parts.motor.next ||
      spec(w, other).group !== 'vehicle'
    )
      continue
    const s = service(other),
      m = s.mission
    if (
      m?.kind !== 'gather' ||
      (m.phase &&
        m.phase !== 'docking' &&
        !(m.phase === 'loading' && other.parts.order.kind === 'move')) ||
      s.yielding ||
      s.sleeping ||
      s.frozenUntil > w.tick ||
      s.disabledUntil > w.tick
    )
      continue
    // An empty miner leaving the platform has right of way. Moving
    // peers retain a stable order regardless of their current heading.
    if (
      other.parts.order.kind === 'move' &&
      !cells.aprons.has(pointKey(w, from)) &&
      (cells.aprons.has(pointKey(w, position(other))) || other.id < e.id)
    )
      continue
    candidates.push(other)
  }
  if (!candidates.length) return false
  candidates.sort((a, b) => distance(position(a)) - distance(position(b)) || a.id - b.id)
  const mask = new Set(occupied)
  for (const other of candidates.slice(0, 6)) {
    const at = position(other),
      key = pointKey(w, at)
    mask.delete(key)
    const path = findPath(map, from, to, movement, mask)
    mask.add(key)
    if (!path?.length) continue
    const corridor = new Set<number>()
    let prev = from
    for (const step of path) {
      corridor.add(pointKey(w, step))
      if (step.x !== prev.x && step.y !== prev.y) {
        corridor.add(pointKey(w, { x: step.x, y: prev.y }))
        corridor.add(pointKey(w, { x: prev.x, y: step.y }))
      }
      prev = step
    }
    // A bounded flood finds a reachable turnout even several cells
    // down a narrow lane. Never send a truck through its waiting peer.
    const drive = w.rules.units[other.type]!.movement,
      blocked = cells.obstacles(other)
    const seen = new Set([key]),
      fringe = [{ p: at, steps: 0 }]
    for (const { p, steps } of fringe) {
      if (steps >= 12) break
      for (const side of ring(p)) {
        if (side.x !== p.x && side.y !== p.y) continue
        const k = pointKey(w, side)
        if (
          seen.has(k) ||
          blocked.has(k) ||
          !terrainSpeed(map, drive, side) ||
          Math.abs(level(map, p) - level(map, side)) > 1
        )
          continue
        seen.add(k)
        if (!corridor.has(k) && !cells.aprons.has(k) && cells.claim(other, k)) {
          const s = service(other)
          navigate(other, side)
          s.yielding = true
          if (s.mission?.kind === 'gather') delete s.mission.phase
          s.workAt = Math.max(s.workAt, w.tick + 120)
          return true
        }
        fringe.push({ p: side, steps: steps + 1 })
      }
    }
  }
  return false
}

function route(
  w: GameWorld,
  e: Actor,
  to: Point,
  range: number,
  occupation: Occupation,
  keepMinerLane: boolean,
  accepts?: (p: Point) => boolean,
) {
  const s = service(e),
    p = position(e),
    movement = w.rules.units[e.type]!.movement
  let reservations: Obstacles | undefined
  function free(key: number, side = false) {
    if (!reservations && occupation.vacant(key, movement === 'air')) return true
    const cells = (reservations ??= occupation.obstacles(e))
    return !cells.has(key) || (side && !!cells.permitCorner?.(key))
  }
  // A corner-only barracks exit can squeeze between two occupied sides.
  // This exception expires as soon as the soldier leaves the foundation.
  if (
    onRamp(w, e) &&
    spec(w, e).group === 'infantry' &&
    Math.max(Math.abs(p.x - to.x), Math.abs(p.y - to.y)) === 1 &&
    free(pointKey(w, to)) &&
    terrainSpeed(surface(w), movement, to)
  )
    return to
  const { width, height } = w.rules.map
  const key = routeKey(width, height, to) + ':' + range + (accepts ? ':fire' : '')
  if (s.goal !== key) {
    s.route = e.parts.motor.next ? [routeKey(width, height, e.parts.motor.next)] : []
    s.retryAt = 0
    s.goal = key
  }
  if (s.retryAt > w.tick) return null
  if (s.route.length) {
    const next = s.route[0]!,
      current = e.parts.motor.next,
      target =
        current && routeKey(width, height, current) === next ? current : routePoint(width, height, next),
      { x, y } = target
    const corner = (a: Point) => {
      const k = pointKey(w, a)
      if (!p.under && !target.under) return k
      const below = { ...a, under: true } as const,
        r = surface(w)
      return terrainSpeed(r, movement, below) && Math.abs(level(r, p) - level(r, below)) <= 1
        ? k + width * height
        : k
    }
    if (
      free(next) &&
      (!(x - p.x && y - p.y) ||
        (movement === 'air' && !!w.rules.strategy?.timing) ||
        // Factory discharge can round a blocked shoulder. Only the final
        // validated step off its own ramp gets this corner exception.
        (s.mission?.kind === 'exit' && same(target, s.mission.target) && onVehicleRamp(w, e)) ||
        (free(corner({ x, y: p.y }), true) && free(corner({ x: p.x, y }), true)))
    )
      return target
    // Two approaching miners can both detour into the same parallel
    // lane, swap directions and do it again. While the first truck is
    // turning or driving out, keep the second truck on its original leg.
    // Only wait for a lower ID, never for an idle miner or a failed path.
    if (
      keepMinerLane &&
      !current &&
      s.mission?.kind === 'gather' &&
      !s.yielding &&
      spec(w, e).group === 'vehicle' &&
      occupation.small.get(next)?.some((other) => {
        if (other.owner !== e.owner || other.id >= e.id || other.parts.order.kind !== 'move') return false
        const peer = service(other)
        return (
          peer.mission?.kind === 'gather' &&
          peer.route.length > 0 &&
          !peer.sleeping &&
          !peer.yielding &&
          peer.disabledUntil <= w.tick &&
          peer.frozenUntil <= w.tick &&
          spec(w, other).group === 'vehicle'
        )
      })
    ) {
      s.retryAt = w.tick + 4
      return null
    }
    s.route = []
    if (occupation.yieldTo(e, next)) {
      s.retryAt = w.tick + 16
      return null
    }
  }
  // Revalidate the door next production pass. A normal route could
  // leave through the middle of the building instead of the apron.
  if (onVehicleRamp(w, e)) {
    s.blocked = 4
    s.retryAt = w.tick + 1
    return null
  }
  // A formation may be ordered to a single cell. Settle near an occupied
  // destination, while reserving exact docking positions for harvesters.
  const occupied = reservations ?? occupation.obstacles(e)
  const busy = range === 0 && occupied.has(routeKey(width, height, to))
  const host = busy && s.mission?.kind === 'enter' ? w.get(s.mission.target) : undefined
  if (host && tagged(w.rules, host.type, 'depot') && spec(w, e).group === 'vehicle') {
    s.retryAt = w.tick + 5
    return null
  }
  const radius =
    busy && s.mission?.kind !== 'gather' && !onRamp(w, e) ? Math.min(4, 1 + s.blocked) * CELL : range
  const connected = reachable(surface(w), movement)
  const { gaps } = occupation
  // Search with the exact current reservations whenever the static
  // partition would treat a traversable cell as blocked.
  const cut =
    movement !== 'air' && gaps.length && gaps.every((k) => occupied.has(k))
      ? partition(surface(w), movement, gaps)
      : null
  const search = (target: Point, reach: number) => {
    if (cut && !canApproach(cut, p, target, reach)) return null
    const dx = Math.abs(target.x - p.x),
      dy = Math.abs(target.y - p.y)
    // A vehicle returning in the opposite direction can start the
    // diagonal first to avoid a stationary half-turn.
    const heading = facing(p, target)
    const reverse = Math.abs(((heading * 32 - (s.hull ?? s.facing * 32) + 384) % 256) - 128) > 96
    const axisFirst =
      !!w.rules.strategy?.timing &&
      spec(w, e).driveSteps === 163 &&
      (reach ? e.parts.order.kind === 'attack' && (!reverse || !!s.guard) : !reverse) &&
      Math.min(dx, dy) * 2 <= Math.max(dx, dy)
    return findPath(surface(w), p, target, movement, occupied, reach, axisFirst, accepts)
  }
  let path = !radius && !connected(p, to) ? null : search(to, radius)
  // Every one-cell approach to a neighbour is at most sqrt(5) cells
  // from the original target. A failed three-cell search ruled all of
  // them out already. Keep the layer-specific fallback for tunnel exits.
  if (
    !path &&
    busy &&
    (radius < 3 * CELL || to.under) &&
    connected(p, to) &&
    s.mission?.kind === 'advance'
  ) {
    for (const near of ring(to))
      if (!occupied.has(pointKey(w, near)) && terrainSpeed(surface(w), movement, near)) {
        path = search(near, CELL)
        if (path) break
      }
  }
  if (!path?.length) {
    if (
      !path &&
      s.blocked >= 1 &&
      w.rules.strategy?.timing &&
      !s.yielding &&
      s.mission?.kind === 'gather' &&
      spec(w, e).group === 'vehicle' &&
      passMiner(w, e, to, occupation, occupied)
    ) {
      s.retryAt = w.tick + 12
      s.blocked = 0
      return null
    }
    s.blocked++
    s.retryAt = w.tick + Math.min(45, 4 + s.blocked * 4) + (e.id % 3)
    if (
      (path || s.blocked >= 4) &&
      e.parts.order.kind === 'move' &&
      (!s.mission || s.mission.kind === 'advance' || s.yielding)
    ) {
      if (!s.yielding) s.mission = null
      stop(e)
    }
    return null
  }
  s.route = path.map((a) => routeKey(width, height, a))
  return path[0]!
}

export const navigationCommands = {
  'order:bombard': order,
  'order:move': order,
  'order:attack': order,
  'order:stop': order,
  'order:guard': order,
  'order:advance': order,
  'order:follow': order,
}
export function navigation(keepMinerLane: boolean, checkShifts: boolean): System<Tactics> {
  return {
    id: 'grid:move',
    version: checkShifts
      ? keepMinerLane
        ? 'battle-11'
        : 'battle-11-foot'
      : keepMinerLane
        ? 'battle-10'
        : 'battle-9',
    after: ['strategy:orders'],
    update: resolveNavigation(keepMinerLane, checkShifts),
  }
}

function resolveNavigation(keepMinerLane: boolean, checkShifts: boolean) {
  return (w: GameWorld) => {
    moves.delete(w)
    let occupation: Occupation | undefined
    let sky: ReturnType<typeof flightSurface> | undefined
    let roofSlots: Map<number, number> | undefined
    const terrain = () => (sky ??= flightSurface(w))
    const actors = w.roster(),
      { profiles } = facilities(w)
    for (let i = 0; i < actors.length; i++) {
      const e = actors[i]!,
        profile = profiles[i]!
      if (!w.remains(actors, e)) continue
      const s = service(e),
        patrol = s.patrol
      if (s.leap) continue
      const unit = profile.unit,
        movement = unit.movement
      if (
        w.rules.strategy?.timing &&
        (movement === 'float' || movement === 'hover') &&
        (e.parts.motor.next || s.halt || s.driveCarry || e.parts.order.kind !== 'idle')
      ) {
        const previous = movingCenter(w, e)
        s.waterOrigin = { x: Math.round(previous.x * 256), y: Math.round(previous.y * 256) }
      } else if (s.waterOrigin) delete s.waterOrigin
      if (movement === 'hover' && !s.lift?.course) hover(w, e)
      if (s.sortie?.course) {
        advanceFlyby(w, e, (occupation ??= new Occupation(w)))
        continue
      }
      if (s.wing?.course) {
        advanceWing(w, e, (occupation ??= new Occupation(w)))
        continue
      }
      if (
        w.rules.strategy!.timing?.flightLevel &&
        (s.flight?.fighter ||
          s.mission?.kind === 'rearm' ||
          e.parts.order.kind === 'attack' ||
          e.parts.order.kind === 'bombard') &&
        profile.product.fixedWing &&
        profile.product.flightTurnRate &&
        tagged(w.rules, e.type, 'airport-bound')
      ) {
        if (!s.parked || e.parts.order.kind !== 'idle')
          flyFighter(w, e, (occupation ??= new Occupation(w)))
        continue
      }
      if (s.flight && (s.lift || s.frozenUntil > w.tick || s.disabledUntil > w.tick)) continue
      if (
        s.flight &&
        (e.parts.order.kind === 'idle' || s.deployed || (s.parked && !profile.product.jumpjet))
      ) {
        const d = profile.product
        const roof = d.jumpjet
          ? terrain().roof(position(e), s.flight.departing ? s.factory : undefined)
          : 0
        if (d.jumpjet && tagged(w.rules, e.type, 'transport') && (!s.parked || s.flight.departing)) {
          // Ground traffic can take the chosen cell during the approach.
          // Recheck before touchdown, without reserving the whole route.
          const pad =
            terrainSpeed(surface(w), 'track', position(e)) &&
            landingCell(w, e, position(e), (occupation ??= new Occupation(w)))
          if (!pad) {
            if (s.mission?.kind === 'unload') s.mission = null
            holdFlight(s, d.jumpjet, roof)
            s.parked = false
            continue
          }
          if (!same(position(e), pad)) {
            navigate(e, pad)
            continue
          }
        }
        settleFlight(s, d, tagged(w.rules, e.type, 'deploy-to-land'), roof)
        if (s.parked && !s.flight && d.jumpjet && tagged(w.rules, e.type, 'transport'))
          occupation = undefined
      }
      if (s.deployment && advanceDeployment(s, w.tick, profile.product.deployment)) continue
      // Keep stopped-between-cells and scripted patrols on the full path.
      if (
        e.parts.order.kind === 'idle' &&
        !patrol &&
        !s.walk?.shift &&
        !s.halt &&
        !e.parts.motor.next &&
        !e.parts.motor.credit
      )
        continue
      if (!e.owner && patrol && e.parts.order.kind === 'idle' && patrol.resume <= w.tick) {
        if (patrol.panic) {
          patrol.resume = w.tick + 60
          w.emit('unit:panic', { ...position(e), owner: 0, unit: e.type, entity: e.id })
          continue
        }
        const target = patrol.returning ? patrol.origin : patrol.target
        if (same(position(e), target) || s.blocked >= 4) {
          if (patrol.exit) {
            detach(w, e)
            w.remove(e.id)
            occupation = undefined
            continue
          }
          patrol.resume = w.tick + (patrol.returning ? patrol.back : patrol.wait)
          patrol.returning = !patrol.returning
          s.blocked = 0
          continue
        }
        navigate(e, target)
      }
      if (
        !unit.speed ||
        (!e.owner &&
          !patrol &&
          e.parts.order.kind !== 'attack' &&
          !(s.fear && profile.product.fraidyCat)) ||
        s.deployed ||
        s.mission?.kind === 'service' ||
        s.lift ||
        s.disabledUntil > w.tick ||
        s.frozenUntil > w.tick ||
        (s.takeoff?.end ?? 0) > w.tick
      )
        continue
      if (s.bow !== undefined && (e.parts.order.kind === 'attack' || e.parts.order.kind === 'bombard')) {
        const rate = profile.product.turnRate!
        const delta = ((s.bow * 32 - s.hull! + 384) % 256) - 128
        s.hull = (s.hull! + Math.sign(delta) * Math.min(Math.abs(delta), rate) + 256) % 256
        s.facing = s.bow
        if (Math.abs(delta) <= rate) delete s.bow
        continue
      }
      if (s.walk?.shift) {
        if (s.retryAt > w.tick) continue
        const at = position(e)
        const veteran = trained(w.rules, e, 'faster') ? w.rules.strategy!.veteranSpeed : 100
        const speed = Math.max(1, Math.floor((unit.speed * veteran * s.speedBoost) / 1000000))
        if (walkStep(s.walk, at, at, prone(e) ? crawlSpeed(speed) : speed)) delete s.walk.shift
        continue
      }
      const end = goal(w, e),
        motor = e.parts.motor,
        p = position(e)
      if (end?.back && s.halt) {
        s.halt.credit -= Math.max(1, unit.speed)
        if (s.halt.credit <= 0) delete s.halt
        continue
      }
      if (end?.roof) {
        const site = end.roof,
          d = spec(w, site),
          corner = position(site),
          jet = profile.product.jumpjet!
        const top = Math.max(100, Math.trunc((unit.speed * s.speedBoost) / 100))
        occupation ??= new Occupation(w)
        const prior = s.flight?.disc,
          start = prior ?? airbornePosition(e),
          oldX = start.x,
          oldY = start.y
        if (
          end.drain &&
          (!prior || prior.target !== site.id || (!prior.arrived && w.tick >= s.scanAfter))
        )
          s.scanAfter =
            w.tick +
            (w.rules.strategy!.timing!.attackMissionRate ?? 14) +
            w.random.below('weapon:disc-mission', 3)
        const slots = (roofSlots ??= new Map())
        const slot = slots.get(site.id) ?? 0
        slots.set(site.id, slot + 1)
        const [ox, oy] = roofOffsets[slot % roofOffsets.length]!
        const next = steerOverBuilding(
          s,
          jet,
          top,
          p,
          start,
          site.id,
          Math.max(0, Math.min((w.rules.map.width - 1) * 256, corner.x * 256 + (d.width - 1) * 128 + ox)),
          Math.max(
            0,
            Math.min((w.rules.map.height - 1) * 256, corner.y * 256 + (d.height - 1) * 128 + oy),
          ),
          terrain(),
        )
        motor.credit = 0
        motor.next = null
        delete s.halt
        if (s.flight?.height) s.parked = false
        if (!same(p, next)) {
          if (occupation.air.has(pointKey(w, next)) && !airborneBalloon(w.rules, e)) {
            const c = s.flight!.disc!
            c.x = oldX
            c.y = oldY
            c.arrived = false
            s.flight!.speed = 0
            continue
          }
          s.flightHeading = s.facing = facing(p, next)
          terrain().cross(e, next)
          occupation.move(e, next)
          w.emit('unit:moved', { entity: e.id, unit: e.type, owner: e.owner, ...next })
          for (const [zone, at] of Object.entries(w.rules.map.zones))
            if (same(next, at))
              w.emit('zone:entered', { zone, entity: e.id, unit: e.type, owner: e.owner, ...next })
        }
        continue
      }
      if (s.flight?.disc) leaveRoof(e)
      if (end?.shift && s.walk) {
        occupation ??= new Occupation(w)
        const slots = [2, 3, 4].filter(
          (slot) =>
            slot !== s.subcell &&
            // A walking preference falls back to the requested slot on a full
            // cell. A shift books it immediately, so it must really be free.
            (checkShifts
              ? occupation!.spawnSlot(p, e.owner, slot)
              : occupation!.infantrySlot(p, slot)) === slot &&
            distanceSquared(standingPoint(p, infantryOffset(slot)), end.at) <= end.range ** 2,
        )
        if (slots.length) {
          s.walk.slot = s.subcell = slots[w.random.below('movement:subcell', slots.length)]!
          // A melee unit which cannot reach from the far side of
          // the cell rebooks a slot, then steps on the fourth frame
          // after arrival. A normal through-step has no such delay.
          s.walk.shift = true
          s.walk.wait = false
          s.retryAt = w.tick + 3
        }
        continue
      }
      if (s.halt && !same(p, s.halt.from)) delete s.halt
      const stepping = e.parts.order.kind === 'move' && motor.next !== null
      if (!end || (!stepping && !end.accepts && distanceSquared(p, end.at) <= end.range ** 2)) {
        if (
          motor.next &&
          motor.credit &&
          (e.parts.order.kind === 'attack' || e.parts.order.kind === 'bombard')
        )
          s.halt = { from: { ...p }, to: { ...motor.next }, credit: motor.credit }
        motor.next = null
        motor.credit = 0
        delete s.throttle
        delete s.hoverThrottle
        if (e.parts.order.kind === 'attack' || e.parts.order.kind === 'bombard') {
          const jet = profile.product.jumpjet
          if (jet && s.ascendAt !== undefined && w.tick >= s.ascendAt) {
            s.flight ??= { height: 0, speed: 0, launch: 1 }
            s.parked = false
            delete s.ascendAt
          }
          if (s.flight) {
            // Holding over the target must keep the same vertical speed
            // as the approach, even when the building disappears.
            const roof = jet ? terrain().roof(p, s.flight.departing ? s.factory : undefined) : 0
            holdFlight(s, jet, Math.max(roof, end?.drop ? 85 : 0))
          }
        }
        if (e.parts.order.kind === 'move') {
          stop(e)
          if (s.mission?.kind === 'advance') s.mission = null
        }
        continue
      }
      if (s.halt) {
        motor.next = s.halt.to
        motor.credit = s.halt.credit
        s.goal = ''
        delete s.halt
      }
      occupation ??= new Occupation(w)
      if (s.mission?.kind !== 'exit' && profile.chrono) {
        jump(w, occupation, e, end.at, end.range, occupation.obstacles(e))
        continue
      }
      const next = route(w, e, end.at, end.range, occupation, keepMinerLane, end.accepts)
      if (e.parts.order.kind !== 'move' || !unit.tags.includes('opportunity'))
        e.parts.weapon.fireAt = null
      if (next && !occupation.claim(e, routeKey(w.rules.map.width, w.rules.map.height, next))) {
        // Keep the route while the winner enters this cell. Replan
        // around an actual occupant, never chase the other truck's turn.
        s.retryAt = w.tick + 4
        continue
      }
      // An occupied edge may become impassable while approaching a moving
      // target. Retrace that partial edge before taking a different heading.
      if (
        motor.next &&
        motor.credit &&
        (!next || !same(motor.next, next)) &&
        e.parts.motor === motor &&
        profile.product.driveSteps &&
        terrainSpeed(surface(w), unit.movement, motor.next)
      ) {
        delete s.driveTurn
        motor.credit = Math.max(0, motor.credit - unit.speed)
        if (motor.credit) continue
      }
      if (!next) {
        delete s.driveTurn
        motor.next = null
        motor.credit = 0
        continue
      }
      if (motor.next && !same(motor.next, next)) motor.credit = 0
      const def = profile.product,
        delay = def.camouflageDelay
      if (delay) s.coverAt = w.tick + 1 + delay
      // Drive nose-first onto the pad. The unloading mission turns the
      // truck in place only after the movement step has finished.
      const heading = facing(p, next)
      const rate = def.turnRate
      if (s.driveTurn && (s.driveTurn.second ? s.driveTurn.to : s.driveTurn.from) !== heading)
        delete s.driveTurn
      if (rate && !s.driveTurn) {
        if (s.turret && !profile.opportunity && (!w.rules.strategy?.timing || !profile.turret))
          delete s.turret
        // Hull and weapon bearings are independent. Do not charge a movement
        // step until the chassis has finished turning onto the route.
        const current = s.hull ?? s.facing * 32
        const delta = ((heading * 32 - current + 384) % 256) - 128
        s.hull = (current + Math.sign(delta) * Math.min(Math.abs(delta), rate) + 256) % 256
        s.facing = heading
        if (s.deckPhase !== undefined && def.group === 'naval' && !def.airWing) {
          if (Math.abs(delta) > rate) s.bow = heading
          else delete s.bow
        }
        // The native turn timer discards the fractional last turn.
        // An initial 96/256 turn at ROT=5 costs 19 stationary frames.
        const drifting = unit.movement === 'hover' && w.rules.strategy!.timing?.hover
        if (!drifting && (w.rules.strategy!.timing ? Math.abs(delta) >= rate : delta !== 0)) {
          if (!motor.credit) motor.next = null
          continue
        }
      } else s.facing = heading
      if (
        !s.driveTurn &&
        rate &&
        def.driveSteps === 163 &&
        w.rules.strategy?.timing?.diagonalSteps === 227 &&
        s.route[1] !== undefined &&
        !p.under &&
        !next.under
      ) {
        const after = routePoint(w.rules.map.width, w.rules.map.height, s.route[1])
        const turn = !after.under && nextBend(heading, next, after)
        if (turn) s.driveTurn = turn
      }
      if (unit.movement === 'air') s.flightHeading = heading
      motor.next = next
      const map = surface(w)
      const rules = w.rules.strategy!
      const timing = rules.timing
      const damaged = timing
        ? (def.group === 'vehicle' || def.group === 'naval') && e.parts.health.hp * 2 <= unit.hp
        : def.group === 'vehicle' && e.parts.health.hp * 2 < unit.hp
      // JumpjetSpeed is used directly by the airborne locomotor.
      const veteran = !def.jumpjet && trained(w.rules, e, 'faster') ? rules.veteranSpeed : 100
      const ore =
        unit.movement !== 'air' && w.globals.economy!.deposits[pointKey(w, next)]
          ? timing
            ? (timing.oreSpeed[unit.movement] ?? 100)
            : 70
          : 100
      const uphill = unit.movement !== 'air' && level(map, next) > level(map, p) ? 80 : 100
      const speed = Math.max(1, Math.floor((unit.speed * veteran * uphill * s.speedBoost) / 1000000))
      const walking = !!timing && def.group === 'infantry' && unit.movement !== 'air'
      const freeStride = walking || (!!timing && unit.movement === 'hover')
      const cost = stepCost(p, next, terrainSpeed(map, unit.movement, next), freeStride)
      if (timing && def.driveSteps) {
        // A drive track advances by a whole number of entries per tick.
        const full = Math.max(1, Math.round((speed * def.driveSteps) / CELL))
        const limit = Math.floor((full * ore * (damaged ? 3 : 4)) / 400)
        let minimum = 0,
          throttleStep = 0,
          lower = 0,
          upper = 1000
        if (def.acceleration) {
          const distance = end.accepts
            ? s.route.length * CELL
            : Math.sqrt(distanceSquared(p, end.at)) - end.range
          const carry = Math.round(((s.driveCarry ?? 0) * CELL) / def.driveSteps)
          // Moving onto a specific tile uses the remaining geometric
          // length. A one-tile diagonal starts inside the braking zone.
          const remaining =
            (end.range ? Math.ceil(distance / CELL) * CELL : distance) - motor.credit - carry
          const prior = s.throttle ?? 0
          upper = Math.min(1000, Math.floor(ore * (damaged ? 7.5 : 10)))
          // At two cells and above the approach order aims half a
          // cell deeper (0x4d56f0). For integer and short fractional
          // ranges this selects the next cell beyond the firing one.
          const deeper = end.range >= 2 * CELL && end.range % CELL <= CELL / 2
          const brakeAt = timing.brakingDistance - (deeper ? 256 : 0)
          const braking = Math.ceil(remaining / 100) < brakeAt
          lower = braking ? timing.minimumThrottle : 0
          throttleStep = braking ? -full * timing.deceleration : def.acceleration
          s.throttle = Math.min(upper, Math.max(lower, prior + throttleStep))
          // Custom low Speed values can round even the terminal throttle
          // down to zero. Allow the initial acceleration delay, never a stall.
          if (braking || s.throttle === upper) minimum = 1
        }
        const steps = Math.min(
          Math.max(1, limit),
          Math.max(minimum, Math.floor((full * (s.throttle ?? 1000)) / 1000)),
        )
        // Native tracks cross cell n at 163n+6 or 227n-2 entries.
        // The unused entries persist between tracks even if the unit
        // parked to load ore. Keep the public credit in map subunits.
        const diagonal = p.x !== next.x && p.y !== next.y
        const length = diagonal ? DIAGONAL : CELL
        const bend = s.driveTurn?.second ? bendTrack(diagonal) : undefined
        const track =
          bend?.steps ??
          (diagonal
            ? (timing.diagonalSteps ?? Math.round((def.driveSteps * DIAGONAL) / CELL))
            : def.driveSteps)
        const threshold = bend?.threshold ?? (diagonal ? timing.diagonalThreshold : timing.driveThreshold)
        const required = Math.ceil((cost * track) / length)
        const completed = Math.round((motor.credit * track) / length) + (s.driveCarry ?? 0) + steps
        if (s.driveTurn) s.hull = bendHull(s.driveTurn, completed / required)
        if (completed < Math.max(1, required + threshold)) {
          if (completed < 0) s.driveCarry = completed
          else delete s.driveCarry
          motor.credit = Math.round((Math.max(0, completed) * length) / track)
          continue
        }
        // Show a complete overlap before committing a vehicle crush. The
        // victim keeps its cell and can still drive clear on this tick.
        if (
          unit.tags.includes('omnicrusher') &&
          motor.credit < cost &&
          occupation.small.get(pointKey(w, next))?.some((v) => spec(w, v).group === 'vehicle')
        ) {
          motor.credit = cost
          delete s.driveCarry
          continue
        }
        s.driveCarry = completed - required
        if (s.driveTurn) {
          if (s.driveTurn.second) {
            s.hull = s.driveTurn.to * 32
            delete s.driveTurn
            // Two bends cannot consume the same step. When the very
            // next edge changes heading, the vehicle starts turning
            // immediately at this center and loses the leftover credit.
            if (rate && s.route[1] !== undefined) {
              const after = routePoint(map.map.width, map.map.height, s.route[1])
              const turn = ((facing(next, after) * 32 - s.hull + 384) % 256) - 128
              if (Math.abs(turn) === 32) {
                s.hull = (s.hull + Math.sign(turn) * Math.min(rate, 32) + 256) % 256
                s.driveCarry = 0
              }
            }
          } else s.driveTurn.second = true
        }
        // Crossing a track boundary updates the throttle a second time,
        // without advancing the track index twice.
        if (s.throttle !== undefined && throttleStep)
          s.throttle = Math.min(upper, Math.max(lower, s.throttle + throttleStep))
        motor.credit = 0
      } else {
        let stride = Math.max(
          1,
          Math.floor(
            (unit.speed * veteran * uphill * s.speedBoost * ore * (damaged ? 75 : 100)) / 10000000000,
          ),
        )
        if (timing && (def.jumpjet || def.fixedWing || unit.movement === 'hover')) {
          const remaining = Math.max(
            1,
            Math.ceil((Math.sqrt(distanceSquared(p, end.at)) - motor.credit - end.range) / 100),
          )
          if (unit.movement === 'air') {
            const moving = e.parts.order.kind === 'move'
            // The open launch bay is not an obstacle. Counting its roof
            // here sends a new jumpjet above cruise, then back down.
            const clearance = def.jumpjet
              ? terrain().clearance(p, next, s.flight?.departing ? s.factory : undefined)
              : 0
            stride = flightStride(
              s,
              def,
              timing,
              stride,
              remaining,
              moving &&
                (!tagged(w.rules, e.type, 'transport') || !!terrainSpeed(surface(w), 'track', end.at)),
              remaining * 100 <= (end.drop ?? 0),
              clearance,
              tagged(w.rules, e.type, 'deploy-to-land'),
            )
            if (def.jumpjet && s.flight?.height) {
              s.parked = false
              delete s.ascendAt
            }
            if (moving && s.flight && def.jumpjet && !s.sortie && !s.wing) {
              const slot =
                s.flight.steering?.slot ??
                (def.group === 'infantry' ? 2 + w.random.below('movement:air-subcell', 3) : 0)
              stride = steerJet(
                s.flight,
                def.jumpjet,
                stride,
                heading,
                remaining,
                motor.credit,
                cost,
                slot,
              )
            }
          } else if (timing.hover)
            stride = hoverStride(s, timing.hover, stride, remaining, heading, rate ?? 1, motor.credit)
        }
        if (walking) {
          if (prone(e)) stride = crawlSpeed(Math.floor(stride / 100)) * 100
          const walk = (s.walk ??= { ...infantryOffset(s.subcell), slot: s.subcell, wait: true })
          const worker = !!(s.factory && timing.slaveMiner && profile.worker)
          if (!worker || walk.wait)
            walk.slot = occupation.infantrySlot(
              next,
              walk.slot || 2 + w.random.below('movement:subcell', 3),
              worker ? e : undefined,
            )
          const hold = walk.wait
          if (!walkStep(walk, p, next, Math.max(1, Math.floor(stride / 100)))) {
            if (!hold) motor.credit = Math.min(cost, motor.credit + stride)
            continue
          }
          motor.credit = 0
        } else {
          motor.credit += stride
          if (motor.credit < cost) continue
          motor.credit -= cost
        }
      }
      motor.next = null
      s.route.shift()
      s.blocked = 0
      if (s.flight?.origin) delete s.flight.origin
      if (s.flight && profile.product.jumpjet) terrain().cross(e, next)
      occupation.move(e, next)
      w.emit('unit:moved', { entity: e.id, unit: e.type, owner: e.owner, ...next })
      for (const [zone, at] of Object.entries(w.rules.map.zones))
        if (same(next, at))
          w.emit('zone:entered', { zone, entity: e.id, unit: e.type, owner: e.owner, ...next })
      if (e.parts.order.kind === 'move' && same(next, end.at)) {
        if (s.yielding && s.mission?.kind === 'gather' && s.workAt)
          s.workAt = Math.max(s.workAt, w.tick + 75)
        stop(e)
        if (s.mission?.kind === 'advance') s.mission = null
        if (profile.worker && s.factory && !s.mission)
          s.mission = { kind: 'gather', target: null, returning: false }
      }
    }
    if (w.rules.strategy?.timing) collectSupplies(w)
  }
}
