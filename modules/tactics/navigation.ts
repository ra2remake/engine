import { detach } from './combat.js'
import { routeKey, routePoint } from './layers.js'
import { pursuesSpy } from './disguise.js'
import { onRamp } from './factory.js'
import { trained } from './veterancy.js'
import { allied } from './model.js'
import { Occupation, jump } from './occupation.js'
import type { Command } from '../../packages/contracts/protocol.js'
import type { System } from '../../packages/simulation/world.js'
import type { Actor, GameWorld, Point, Tactics } from './model.js'
import {
  CELL,
  facing,
  position,
  same,
  stop,
  haltForAttack,
  distanceSquared,
  terrainSpeed,
} from './model.js'
import {
  surface,
  intactObstacle,
  brokenDeck,
  center,
  level,
  nearActor,
  pointKey,
  ring,
  service,
  spec,
  tagged,
} from './base.js'
import type { Obstacles } from './path.js'
import { connectedTo, canApproach, findPath, partition, stepCost, reachable } from './path.js'
import { rescueGrapple, attackAllowed, canSee, bombardWeapon, weaponChoice } from './targeting.js'
import { navigate } from './harvest.js'
import { owned, point, packYard } from './production.js'

// Correct blocked ground clicks before committing a mission. Keep ordinary
// clicks cheap and leave moving obstacles to the reservation system.
function destination(w: GameWorld, e: Actor, c: Command) {
  const at = point(w, c)
  if (!at) return null
  const move = w.rules.units[e.type]!.movement
  const key = pointKey(w, at)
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
      (!intactObstacle(w, key) &&
        !(
          w.rules.map.match!.bridges[key] &&
          !w.rules.map.match!.underDeck?.[key] &&
          brokenDeck(w).includes(key)
        )))
  )
    return at
  const from = position(e),
    occupied = new Set(new Occupation(w).obstacles(e))
  occupied.delete(pointKey(w, from))
  const jump = tagged(w.rules, e.type, 'chronojump')
  const valid = jump
    ? (p: Point) => terrainSpeed(surface(w), move, p) && !occupied.has(pointKey(w, p))
    : connectedTo(surface(w), move, [from], occupied)
  let best: Point | null = null,
    distance = Infinity,
    approach = Infinity
  const extent = Math.max(w.rules.map.width, w.rules.map.height)
  for (let radius = 1; radius < extent && (radius * CELL) ** 2 <= distance; radius++) {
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
    !s.ammo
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
      (!force && allied(w.rules, target.owner, e.owner) && !rescueGrapple(w, e, target)) ||
      !canSee(w, e.owner, target, undefined, undefined, force)
    )
      return 'INVALID_TARGET'
    const choice = weaponChoice(w, e, target)
    if (!choice || (allied(w.rules, target.owner, e.owner) && choice.weapon.mode === 'control'))
      return 'NO_WEAPON'
    const previous = e.parts.order
    if (previous.kind === 'attack' && previous.target === target.id) {
      if (!s.automatic && !s.mission && !!previous.force === force) return null
    } else haltForAttack(e)
    s.mission = null
    s.automatic = false
    s.blocked = 0
    e.parts.order = { kind: 'attack', target: target.id, ...(force ? { force: true } : {}) }
  } else if (c.type === 'order:follow') {
    const id = c.payload.target
    const target = typeof id === 'number' ? w.get(id) : undefined
    if (!def.speed || !target || e.id === target.id || !canSee(w, e.owner, target))
      return 'INVALID_TARGET'
    if (s.mission?.kind === 'escort' && s.mission.target === target.id) return null
    stop(e)
    s.deployed = false
    s.blocked = 0
    s.mission = { kind: 'escort', target: target.id }
  } else if (c.type === 'order:guard') {
    stop(e)
    s.mission = null
    s.guard = true
    s.scanAfter = w.tick
    s.blocked = 0
  } else if (c.type === 'order:stop') {
    stop(e)
    s.mission = null
    s.blocked = 0
    delete s.oreTarget
    s.scanAfter = w.tick + w.rules.tickRate
  } else {
    const at = def.speed && destination(w, e, c)
    if (!at) return 'INVALID_DESTINATION'
    if (
      c.type === 'order:advance'
        ? s.mission?.kind === 'advance' && same(s.mission.target, at)
        : !s.mission && e.parts.order.kind === 'move' && same(e.parts.order.destination, at)
    )
      return null
    s.deployed = false
    s.blocked = 0
    delete s.oreTarget
    s.mission = c.type === 'order:advance' ? { kind: 'advance', target: at } : null
    navigate(e, at)
  }
  return null
}
function goal(w: GameWorld, e: Actor) {
  const o = e.parts.order
  if (o.kind === 'bombard') {
    const choice = bombardWeapon(w, e, o.destination)
    if (!choice || service(e).blocked >= 4) {
      stop(e)
      return
    }
    return { at: o.destination, range: choice.range }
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
  if (distanceSquared(from, at) <= choice.range ** 2) return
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
  return { at, range: choice.range }
}

function route(
  w: GameWorld,
  e: Actor,
  to: Point,
  range: number,
  occupied: Obstacles,
  occupation: Occupation,
) {
  const s = service(e),
    p = position(e),
    movement = w.rules.units[e.type]!.movement
  // A corner-only barracks exit can squeeze between two occupied sides.
  // This exception expires as soon as the soldier leaves the foundation.
  if (
    onRamp(w, e) &&
    spec(w, e).group === 'infantry' &&
    Math.max(Math.abs(p.x - to.x), Math.abs(p.y - to.y)) === 1 &&
    !occupied.has(pointKey(w, to)) &&
    terrainSpeed(surface(w), movement, to)
  )
    return to
  const { width, height } = w.rules.map
  const key = routeKey(width, height, to) + ':' + range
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
      !occupied.has(next) &&
      (!(x - p.x && y - p.y) ||
        (!occupied.has(corner({ x, y: p.y })) && !occupied.has(corner({ x: p.x, y }))))
    )
      return target
    s.route = []
    if (occupation.yieldTo(e, next)) {
      s.retryAt = w.tick + 16
      return null
    }
  }
  // A formation may be ordered to a single cell. Settle near an occupied
  // destination, while reserving exact docking positions for harvesters.
  const busy = range === 0 && occupied.has(pointKey(w, to))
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
    return findPath(surface(w), p, target, movement, occupied, reach)
  }
  let path = !radius && !connected(p, to) ? null : search(to, radius)
  if (!path && busy && connected(p, to) && s.mission?.kind === 'advance') {
    for (const near of ring(to))
      if (!occupied.has(pointKey(w, near)) && terrainSpeed(surface(w), movement, near)) {
        path = search(near, CELL)
        if (path) break
      }
  }
  if (!path?.length) {
    s.blocked++
    s.retryAt = w.tick + Math.min(45, 4 + s.blocked * 4) + (e.id % 3)
    if (
      (path || s.blocked >= 4) &&
      e.parts.order.kind === 'move' &&
      (!s.mission || s.mission.kind === 'advance')
    ) {
      s.mission = null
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
export const navigation: System<Tactics> = {
  id: 'grid:move',
  version: 'battle-9',
  after: ['strategy:orders'],
  update(w) {
    let occupation: Occupation | undefined
    for (const e of w.entities()) {
      const s = service(e),
        patrol = s.patrol
      // Keep stopped-between-cells and scripted patrols on the full path.
      if (
        e.parts.order.kind === 'idle' &&
        !patrol &&
        !s.halt &&
        !e.parts.motor.next &&
        !e.parts.motor.credit
      )
        continue
      const unit = w.rules.units[e.type]!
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
        (!e.owner && !patrol && e.parts.order.kind !== 'attack') ||
        s.deployed ||
        s.mission?.kind === 'service' ||
        s.lift ||
        s.disabledUntil > w.tick ||
        s.frozenUntil > w.tick ||
        (s.takeoff?.end ?? 0) > w.tick
      )
        continue
      const end = goal(w, e),
        motor = e.parts.motor,
        p = position(e)
      if (s.halt && !same(p, s.halt.from)) delete s.halt
      const stepping = e.parts.order.kind === 'move' && motor.next !== null
      if (!end || (!stepping && distanceSquared(p, end.at) <= end.range ** 2)) {
        if (
          motor.next &&
          motor.credit &&
          (e.parts.order.kind === 'attack' || e.parts.order.kind === 'bombard')
        )
          s.halt = { from: { ...p }, to: { ...motor.next }, credit: motor.credit }
        motor.next = null
        motor.credit = 0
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
      const occupied = occupation.obstacles(e)
      if (s.mission?.kind !== 'exit' && tagged(w.rules, e.type, 'chronojump')) {
        jump(w, occupation, e, end.at, end.range, occupied)
        continue
      }
      const next = route(w, e, end.at, end.range, occupied, occupation)
      e.parts.weapon.fireAt = null
      if (!next) {
        motor.next = null
        motor.credit = 0
        continue
      }
      if (motor.next && !same(motor.next, next)) motor.credit = 0
      const def = spec(w, e),
        delay = def.camouflageDelay
      if (delay) s.coverAt = w.tick + 1 + delay
      const heading = facing(p, next)
      const rate = def.turnRate
      if (rate) {
        // Hull and weapon bearings are independent. Do not charge a movement
        // step until the chassis has finished turning onto the route.
        const current = s.hull ?? s.facing * 32
        const delta = ((heading * 32 - current + 384) % 256) - 128
        s.hull = (current + Math.sign(delta) * Math.min(Math.abs(delta), rate) + 256) % 256
        s.facing = heading
        if (delta) {
          motor.next = null
          continue
        }
      } else s.facing = heading
      if (unit.movement === 'air') s.flightHeading = heading
      motor.next = next
      const map = surface(w)
      const damage = e.parts.health.hp * 2 < unit.hp && def.group === 'vehicle' ? 75 : 100
      const veteran = trained(w.rules, e, 'faster') ? w.rules.strategy!.veteranSpeed : 100
      const ore = unit.movement !== 'air' && w.globals.economy!.deposits[pointKey(w, next)] ? 70 : 100
      const uphill = unit.movement !== 'air' && level(map, next) > level(map, p) ? 80 : 100
      motor.credit += Math.max(
        1,
        Math.floor((unit.speed * damage * veteran * uphill * s.speedBoost * ore) / 10000000000),
      )
      const cost = stepCost(p, next, terrainSpeed(map, unit.movement, next))
      if (motor.credit < cost) continue
      motor.credit -= cost
      motor.next = null
      s.route.shift()
      s.blocked = 0
      occupation.move(e, next)
      w.emit('unit:moved', { entity: e.id, unit: e.type, owner: e.owner, ...next })
      for (const [zone, at] of Object.entries(w.rules.map.zones))
        if (same(next, at))
          w.emit('zone:entered', { zone, entity: e.id, unit: e.type, owner: e.owner, ...next })
      if (e.parts.order.kind === 'move' && same(next, end.at)) {
        stop(e)
        if (s.mission?.kind === 'advance') s.mission = null
        if (tagged(w.rules, e.type, 'worker') && s.factory && !s.mission)
          s.mission = { kind: 'gather', target: null, returning: false }
      }
    }
  },
}
