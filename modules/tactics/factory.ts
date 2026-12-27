import { driveable, footprint, infantryDoor, rampTurns, type Size } from './foundation.js'
import { freePad } from './airfields.js'
import type { Actor, GameWorld, Point, ReadActor } from './model.js'
import { allied, facing, position, terrainSpeed, stop, same } from './model.js'
import {
  surface,
  emitUnit,
  findExit,
  level,
  occupiedCells,
  Occupants,
  pointKey,
  ring,
  service,
  spec,
  assignMiner,
  tagged,
} from './base.js'

type Door = { spawn: Point; target: Point | null; pad?: number; path?: Point[] }

// A central pad is shared by the vehicle and infantry queues. Opposing
// teams must travel the same distance to reach their respective roads.
function mirrored(w: GameWorld, factory: ReadActor) {
  return w.rules.map.match?.front?.bases.some(
    (b) => b.mirrored && allied(w.rules, b.owner, factory.owner),
  )
}

function airExit(w: GameWorld, factory: ReadActor, type: string): Door | undefined {
  const box = spec(w, factory),
    origin = position(factory)
  if (tagged(w.rules, type, 'airport-bound')) {
    const slot = freePad(w, factory)
    return slot ? { spawn: slot.at, pad: slot.index, target: null } : undefined
  }
  // The roof and the ground door are independent movement layers.
  const air = occupiedCells(w, 0, true)
  const top = { x: origin.x + Math.floor(box.width / 2), y: origin.y + Math.floor(box.height / 2) }
  // Jump infantry can stand in front of the barracks for the launch.
  // A full ground perimeter must not block their independent air exit.
  let doorstep: Point | undefined
  const airborneInfantry =
    w.rules.strategy!.timing && w.rules.strategy!.products[type]!.jumpjet && infantryDoor(box)
  if (!airborneInfantry && w.rules.strategy!.products[type]!.group === 'infantry') {
    const ground = occupiedCells(w)
    const door = box.exit
    const front = door
      ? { x: origin.x + door.x + door.dx, y: origin.y + door.y + door.dy }
      : { x: top.x, y: origin.y + box.height }
    doorstep = [front, ...ring(origin, box.width, box.height)].find(
      (p) =>
        terrainSpeed(surface(w), 'foot', p) &&
        terrainSpeed(surface(w), 'air', p) &&
        !air.has(pointKey(w, p)) &&
        !ground.has(pointKey(w, p)),
    )
  }
  const post = tagged(w.rules, factory.type, 'command-post')
  const spawn = post
    ? !air.has(pointKey(w, top)) && terrainSpeed(surface(w), 'air', top)
      ? top
      : undefined
    : (doorstep ??
      [top, ...footprint(origin, box)].find(
        (p) => terrainSpeed(surface(w), 'air', p) && !air.has(pointKey(w, p)),
      ) ??
      findExit(w, origin, type, box, 1))
  if (!spawn) return
  // Clear the roof for subsequent deliveries even without a rally point.
  // A mobile flyer can still be redirected during its vertical takeoff.
  const rally = factory.parts.service?.rally
  const forward = { x: post && mirrored(w, factory) ? origin.x - 1 : origin.x + box.width, y: top.y }
  const target =
    rally && terrainSpeed(surface(w), 'air', rally)
      ? null
      : ([forward, ...ring(origin, box.width, box.height)].find(
          (p) => !same(p, spawn) && terrainSpeed(surface(w), 'air', p) && !air.has(pointKey(w, p)),
        ) ?? null)
  return { spawn, target }
}

// Moving aside is a normal one-step movement. Only commit it if all
// blockers can move. No stacking, teleporting or moving a deployed unit.
// Find an entire chain before assigning moves. Only the initial blocker may
// be hostile. Search orthogonally so no order cuts through an occupied corner.
function pushLine(w: GameWorld, first: Actor, owner: number, avoid: Set<number>) {
  const occupied = occupiedCells(w),
    units = new Map<number, Actor>()
  for (const e of w.entities()) {
    if (w.rules.units[e.type]!.movement === 'air' || service(e).lift) continue
    const p = pointKey(w, position(e))
    if (spec(w, e).group === 'vehicle') units.set(p, e)
    if (e.parts.motor.next) avoid.add(pointKey(w, e.parts.motor.next))
  }
  const q = [first],
    parent = new Map<Actor, Actor>(),
    seen = new Set([first])
  for (const e of q) {
    const from = position(e),
      move = w.rules.units[e.type]!.movement
    for (const p of ring(from)) {
      if (p.x !== from.x && p.y !== from.y) continue
      const k = pointKey(w, p)
      if (
        avoid.has(k) ||
        !terrainSpeed(surface(w), move, p) ||
        Math.abs(level(surface(w), p) - level(surface(w), from)) > 1
      )
        continue
      if (!occupied.has(k)) {
        const orders: { actor: Actor; to: Point }[] = []
        let to = p
        for (let actor: Actor | undefined = e; actor; actor = parent.get(actor)) {
          orders.push({ actor, to })
          to = { ...position(actor) }
        }
        return orders
      }
      const other = units.get(k)
      if (!other || other.owner !== owner || seen.has(other)) continue
      const s = service(other)
      if (
        !w.rules.units[other.type]!.speed ||
        s.deployed ||
        s.frozenUntil > w.tick ||
        s.disabledUntil > w.tick ||
        s.mission?.kind === 'exit' ||
        s.mission?.kind === 'service' ||
        other.parts.motor.next
      )
        continue
      parent.set(other, e)
      seen.add(other)
      q.push(other)
    }
  }
  return undefined
}
function clearDoor(w: GameWorld, origin: Point, box: Size, out: Point, owner: number) {
  const unavailable = new Set<number>([pointKey(w, out)])
  const orders: { actor: Actor; to: Point }[] = []
  let moving = false
  for (const e of w.entities()) {
    const unit = w.rules.units[e.type]!
    if (unit.movement === 'air' || service(e).lift || !same(position(e), out)) continue
    const s = service(e)
    if (!e.owner || !unit.speed || s.deployed || s.disabledUntil > w.tick || s.frozenUntil > w.tick)
      return false
    if (e.parts.order.kind === 'move' && !same(e.parts.order.destination, out) && s.blocked < 2) {
      moving = true
      continue
    }
    if (s.mission?.kind === 'service' || s.mission?.kind === 'exit') return false
    const to = clearance(w, out, origin, box, unit.movement, unavailable)
    if (!to) {
      const chain = pushLine(w, e, owner, unavailable)
      if (!chain) return false
      for (const order of chain) {
        orders.push(order)
        unavailable.add(pointKey(w, order.to))
      }
      continue
    }
    unavailable.add(pointKey(w, to))
    orders.push({ actor: e, to })
  }
  for (const { actor, to } of orders) {
    stop(actor)
    const s = service(actor)
    s.blocked = 0
    if (s.mission) s.yielding = true
    actor.parts.order = { kind: 'move', destination: to }
  }
  return moving || orders.length > 0
}

// Stuck queues retry together, often testing many doors on the same tick.
// Record the only occupant, or zero for terrain, reservations and overlaps.
// A factory may ignore its own footprint but never a unit on its ramp.
export class ProductionTraffic {
  private cells: Occupants | undefined
  invalidate() {
    this.cells = undefined
  }
  excluding(w: GameWorld, factory: number) {
    if (!this.cells) {
      const cells = new Occupants(w)
      for (const e of w.roster()) {
        if (w.rules.units[e.type]!.movement === 'air') continue
        const p = e.parts.motor.next
        if (p) cells.reserve(pointKey(w, p))
        const departure = e.parts.service?.mission
        if (departure?.kind === 'exit') cells.reserve(pointKey(w, departure.target))
      }
      this.cells = cells
    }
    return this.cells.excluding(factory)
  }
}

// A vehicle uses the same paths during delivery and after a late obstruction.
// It may only turn at the outer edge, even when a new building appears while
// the gate is opening. Keep the old rally separate from this short route.
function vehicleExit(
  w: GameWorld,
  factory: ReadActor,
  type: string,
  traffic: Pick<ReadonlySet<number>, 'has'>,
  current?: Point,
) {
  const box = spec(w, factory),
    origin = position(factory),
    door = box.exit!
  const spawn = { x: origin.x + door.x, y: origin.y + door.y }
  const floor = surface(w),
    speed = w.rules.units[type]!.movement
  const ground = (p: Point) =>
    !!terrainSpeed(floor, speed, p) && Math.abs(level(floor, p) - level(floor, origin)) <= 1
  const available = (p: Point) =>
    ground(p) && ((!!current && same(current, p)) || !traffic.has(pointKey(w, p)))
  const ahead = (p: Point) => ({ x: p.x + door.dx, y: p.y + door.dy })
  const ramp: Point[] = []
  let out = spawn
  while (driveable(origin, box, out)) {
    ramp.push(out)
    out = ahead(out)
  }
  if (
    !ramp.length ||
    (out.x >= origin.x &&
      out.x < origin.x + box.width &&
      out.y >= origin.y &&
      out.y < origin.y + box.height)
  )
    return
  // From a shoulder, come back to the lip to change lanes. Avoid
  // rechecking cells behind a vehicle that has already passed them.
  const index = current ? ramp.findIndex((q) => same(q, current)) : 0
  const path = ramp.slice(index < 0 ? -1 : index + 1)
  if ((!current && !available(spawn)) || !path.every(available)) return
  if (available(out)) {
    path.push(out)
    const front = ahead(out)
    if (available(front) && Math.abs(level(floor, front) - level(floor, out)) <= 1) path.push(front)
    return { spawn, target: path.at(-1)!, path }
  }
  const turns = rampTurns(origin, box, out).filter(
    ({ via, target, corners }) => available(via) && ground(target) && (!corners || corners.every(ground)),
  )
  // Use a free lane before displacing a parked unit.
  const turn = turns.find((t) => available(t.target))
  if (turn) {
    if (current && same(current, turn.via)) path.length = 0
    else path.push(turn.via)
    path.push(turn.target)
    return { spawn, target: turn.target, path }
  }
  if (
    (ground(out) && clearDoor(w, origin, box, out, factory.owner)) ||
    turns.some(({ target }) => clearDoor(w, origin, box, target, factory.owner))
  )
    return 'clearing' as const
  return undefined
}

// Check the whole ramp and the first exterior cell before materialising a unit.
function release(
  w: GameWorld,
  factory: ReadActor,
  type: string,
  phase: ProductionTraffic,
): Door | 'clearing' | undefined {
  if ((factory.parts.service!.gate?.end ?? 0) > w.tick) return
  const box = spec(w, factory),
    origin = position(factory),
    post = tagged(w.rules, factory.type, 'command-post'),
    door =
      box.exit && post && mirrored(w, factory)
        ? { ...box.exit, dx: -box.exit.dx, dy: -box.exit.dy }
        : box.exit
  const speed = w.rules.units[type]!.movement,
    unit = w.rules.strategy!.products[type]!
  if (speed === 'air') return airExit(w, factory, type)
  if (!door) {
    const spawn = findExit(w, origin, type, box, unit.group === 'infantry' ? 1 : 2)
    return spawn ? { spawn, target: clearance(w, spawn, origin, box, speed) } : undefined
  }
  const inside = (p: Point) =>
    p.x >= origin.x && p.x < origin.x + box.width && p.y >= origin.y && p.y < origin.y + box.height
  const at = { x: origin.x + door.x, y: origin.y + door.y }
  const traffic = phase.excluding(w, factory.id)
  const allowed = (p: Point) => !!terrainSpeed(surface(w), speed, p) && !traffic.has(pointKey(w, p))
  const ahead = (p: Point) => ({ x: p.x + door.dx, y: p.y + door.dy })
  const ramp = (post || unit.group === 'vehicle') && driveable(origin, box, at)
  if (ramp && !post && w.rules.strategy?.timing) return vehicleExit(w, factory, type, traffic)
  let out = at
  while (inside(out)) {
    if (ramp && (!allowed(out) || !driveable(origin, box, out))) return
    out = ahead(out)
  }
  const passable = (p: Point) =>
    allowed(p) && Math.abs(level(surface(w), p) - level(surface(w), origin)) <= 1
  if (!post && unit.group === 'infantry' && infantryDoor(box)) {
    const exits = [out, ...ring(origin, box.width, box.height)].filter(passable)
    for (const target of exits) {
      const spawn =
        same(out, target) && w.rules.strategy?.timing
          ? at
          : {
              x: Math.max(origin.x, Math.min(origin.x + box.width - 1, target.x)),
              y: Math.max(origin.y, Math.min(origin.y + box.height - 1, target.y)),
            }
      if (!allowed(spawn)) continue
      if (!same(out, target)) return { spawn, target }
      // 0x444D17: an AI training infantry switches to area guard. Spread
      // the first steps over free diagonals without replacing player rallies.
      if (
        w.rules.strategy?.timing &&
        w.rules.map.match?.computerPlayers?.includes(factory.owner) &&
        !factory.parts.service?.rally
      ) {
        const cross = [
          { x: spawn.x - 1, y: spawn.y + 1 },
          { x: spawn.x + 1, y: spawn.y - 1 },
        ].filter((q) => !inside(q) && passable(q))
        if (cross.length) return { spawn, target: cross[w.random.below('factory:exit', cross.length)]! }
      }
      const next = passable(ahead(out)) ? ahead(out) : clearance(w, target, origin, box, speed, traffic)
      return { spawn, target: next ?? target }
    }
    return
  }
  if (!passable(out)) {
    if (ramp) {
      if (terrainSpeed(surface(w), speed, out) && clearDoor(w, origin, box, out, factory.owner))
        return 'clearing'
      if (
        w
          .roster()
          .some(
            (u) =>
              w.rules.units[u.type]!.speed &&
              w.rules.units[u.type]!.movement !== 'air' &&
              same(position(u), out) &&
              !service(u).lift,
          )
      )
        return
      // A solid obstruction may close the middle of a wide gate. The
      // adjacent lanes still use the factory's own driveable apron.
      const sides = [-1, 1]
        .map((sign) => ({ x: out.x + sign * door.dy, y: out.y + sign * door.dx }))
        .filter(
          (p) =>
            allowed({ x: p.x - door.dx, y: p.y - door.dy }) &&
            driveable(origin, box, { x: p.x - door.dx, y: p.y - door.dy }),
        )
      const side = sides.find(passable)
      if (side) return { spawn: at, target: side }
      if (
        sides.some(
          (p) => terrainSpeed(surface(w), speed, p) && clearDoor(w, origin, box, p, factory.owner),
        )
      )
        return 'clearing'
      return
    }
    // A one-cell pocket is a valid barracks exit, even with no second step.
    const other = [...ring(origin, box.width, box.height)]
      .filter(passable)
      .sort(
        (a, b) =>
          Math.abs(a.x - out.x) + Math.abs(a.y - out.y) - Math.abs(b.x - out.x) - Math.abs(b.y - out.y),
      )[0]
    if (!other) return
    return { spawn: other, target: clearance(w, other, origin, box, speed) }
  }
  const front = ahead(out)
  const room = passable(front) && Math.abs(level(surface(w), front) - level(surface(w), out)) <= 1
  // Both queues use this pad. Without a rally point, idle infantry would
  // occupy the entire apron and block even a fully paid vehicle. Leave a
  // corridor on either side of the gate and fill the wings from the inside.
  if (post && !room && !factory.parts.service?.rally) {
    for (let width = 2; width <= 6; width++)
      for (let depth = 0; depth <= width; depth++)
        for (const side of [-width, width]) {
          const target = {
            x: out.x + depth * door.dx - side * door.dy,
            y: out.y + depth * door.dy + side * door.dx,
          }
          if (passable(target)) return { spawn: at, target }
        }
  }
  if (ramp) return { spawn: at, target: room ? front : out }
  return { spawn: out, target: room ? front : clearance(w, out, origin, box, speed) }
}
function clearance(
  w: GameWorld,
  spawn: Point,
  origin: Point,
  box: { width: number; height: number },
  speed: string,
  avoid?: Pick<ReadonlySet<number>, 'has'>,
) {
  const blocked = occupiedCells(w)
  for (const cell of footprint(origin, box)) blocked.add(pointKey(w, cell))
  // Prefer an outward orthogonal step before trying the two sides.
  const score = (p: Point) =>
    Math.abs(2 * (p.x - origin.x) - box.width + 1) + Math.abs(2 * (p.y - origin.y) - box.height + 1)
  return (
    [...ring(spawn)]
      .filter(
        (p) =>
          (p.x === spawn.x || p.y === spawn.y) &&
          terrainSpeed(surface(w), speed, p) &&
          !blocked.has(pointKey(w, p)) &&
          !avoid?.has(pointKey(w, p)) &&
          Math.abs(level(surface(w), p) - level(surface(w), spawn)) <= 1,
      )
      .sort((a, b) => score(b) - score(a))[0] ?? null
  )
}
export function deliver(w: GameWorld, factory: ReadActor, type: string, phase = new ProductionTraffic()) {
  const door = release(w, factory, type, phase)
  if (door) phase.invalidate()
  if (!door || door === 'clearing') return door
  const e = emitUnit(w, factory.owner, type, door.spawn)
  const s = service(e)
  s.factory = factory.id
  if (door.pad !== undefined) {
    s.pad = door.pad
    s.parked = true
  }
  const host = spec(w, factory),
    soldier = spec(w, e)
  const duration = host.gateTime
  if (duration) {
    const air = w.rules.units[type]!.movement === 'air'
    service(w.get(factory.id)!).gate = { start: w.tick, end: w.tick + duration, air }
  }
  // A flyer starts on the launch pad even when the building has no roof
  // animation. Neither the pad nor the climb reserves a ground exit.
  if (door.pad === undefined && w.rules.units[type]!.movement === 'air') {
    s.parked = true
    if (w.rules.strategy?.timing && soldier.jumpjet) {
      s.flight = {
        height: 0,
        speed: 0,
        launch: 0,
        ...(!infantryDoor(host) ? { departing: true as const } : {}),
      }
    } else
      s.takeoff = {
        start: w.tick,
        climb: w.tick + 4,
        end: w.tick + Math.max(10, Math.ceil((duration ?? 0) * 0.4)),
      }
  }
  if (w.rules.strategy?.timing && host.exit && soldier.group === 'infantry' && infantryDoor(host)) {
    const offset = host.exit.offset ?? { x: 0, y: 0 }
    if (w.rules.units[type]!.movement !== 'air') {
      s.walk = { ...offset, slot: 0, wait: true }
    } else if (s.flight && host.exit.offset) s.flight.origin = { ...offset }
  }
  const set = factory.parts.service!.rally
  const rally = set && terrainSpeed(surface(w), w.rules.units[type]!.movement, set) ? { ...set } : null
  if (door.target) {
    // Units spawn already pointing out of the factory.
    s.facing = facing(door.spawn, door.path?.[0] ?? door.target)
    if (door.path) {
      if (s.hull !== undefined) s.hull = s.facing * 32
      // Use normal movement and reservations, including when a new blocker
      // appears during the gate animation. Do not path through a side wall.
      s.goal = pointKey(w, door.target) + ':0'
      s.route = door.path.map((p) => pointKey(w, p))
      s.retryAt = w.tick + (duration ?? 0)
    }
    s.mission = { kind: 'exit', target: door.target, rally }
    e.parts.order = { kind: 'move', destination: door.target }
  } else if (rally && door.pad === undefined && !tagged(w.rules, type, 'miner'))
    e.parts.order = { kind: 'move', destination: rally }
  return e
}
export function onRamp(w: GameWorld, e: Actor) {
  const s = service(e)
  if (s.mission?.kind !== 'exit' || w.rules.units[e.type]!.movement === 'air') return false
  const building = w.get(s.factory)
  if (!building) return false
  const box = spec(w, building)
  if (infantryDoor(box) && spec(w, e).group === 'infantry') {
    const p = position(e),
      at = position(building)
    return p.x >= at.x && p.x < at.x + box.width && p.y >= at.y && p.y < at.y + box.height
  }
  return box.producers.includes('vehicle') && driveable(position(building), box, position(e))
}
export function onVehicleRamp(w: GameWorld, e: Actor) {
  const s = service(e)
  if (
    s.mission?.kind !== 'exit' ||
    !w.rules.strategy?.timing ||
    spec(w, e).group !== 'vehicle' ||
    !onRamp(w, e)
  )
    return false
  const base = w.get(s.factory)!
  return !!spec(w, base).exit && !tagged(w.rules, base.type, 'command-post')
}
export function finishDeparture(w: GameWorld, e: Actor) {
  const s = service(e),
    m = s.mission
  if (m?.kind !== 'exit') return
  if (e.parts.order.kind === 'move' && s.blocked < 4 && !same(position(e), m.target)) return
  if (onRamp(w, e)) {
    // A unit arriving at the door after delivery must not trap the
    // vehicle indefinitely or create a path through another side.
    const base = w.get(s.factory)!,
      box = spec(w, base),
      p = position(base),
      door = box.exit!
    if (infantryDoor(box)) {
      const exit = findExit(w, p, e.type, box, 1)
      if (exit) {
        s.blocked = 0
        m.target = exit
        e.parts.order = { kind: 'move', destination: exit }
      }
      return
    }
    if (onVehicleRamp(w, e)) {
      if (s.retryAt > w.tick) return
      const lane = vehicleExit(w, base, e.type, occupiedCells(w, base.id), position(e))
      if (!lane || lane === 'clearing') {
        s.retryAt = w.tick + 12
        return
      }
      s.blocked = 0
      m.target = lane.target
      s.goal = pointKey(w, lane.target) + ':0'
      s.route = lane.path.map((q) => pointKey(w, q))
      e.parts.order = { kind: 'move', destination: lane.target }
      return
    }
    const out = { x: p.x + door.x, y: p.y + door.y }
    while (out.x >= p.x && out.x < p.x + box.width && out.y >= p.y && out.y < p.y + box.height) {
      out.x += door.dx
      out.y += door.dy
    }
    const blocked = occupiedCells(w, base.id)
    if (blocked.has(pointKey(w, out)) && !clearDoor(w, p, box, out, base.owner)) {
      for (const sign of [-1, 1]) {
        const side = { x: out.x + sign * door.dy, y: out.y + sign * door.dx }
        if (!terrainSpeed(surface(w), w.rules.units[e.type]!.movement, side)) continue
        if (!blocked.has(pointKey(w, side)) || clearDoor(w, p, box, side, base.owner)) {
          Object.assign(out, side)
          break
        }
      }
    }
    s.blocked = 0
    m.target = out
    e.parts.order = { kind: 'move', destination: out }
    return
  }
  stop(e)
  s.mission = null
  s.blocked = 0
  if (tagged(w.rules, e.type, 'miner')) assignMiner(w, e)
  else if (m.rally && !same(position(e), m.rally)) e.parts.order = { kind: 'move', destination: m.rally }
}
export function leaveDepot(w: GameWorld, e: Actor, b: Actor) {
  const origin = position(b),
    box = spec(w, b),
    movement = w.rules.units[e.type]!.movement
  const front = { x: origin.x + box.width, y: position(e).y }
  const cells = [front, { ...front, y: front.y - 1 }, { ...front, y: front.y + 1 }].filter(
    (at) =>
      terrainSpeed(surface(w), movement, at) &&
      Math.abs(level(surface(w), at) - level(surface(w), origin)) <= 1,
  )
  const blocked = occupiedCells(w, e.id)
  const clear = cells.find((p) => !blocked.has(pointKey(w, p)))
  if (!clear && cells.some((p) => clearDoor(w, origin, box, p, b.owner))) return null
  return clear
}
