import { surface, shedParasite, sameLayer } from './base.js'
import { routeKey } from './layers.js'
import { allied } from './model.js'
import { entryDuration, infantryOffset, walkStep } from './walking.js'
import { groundOccupied, dockingObstacles, Occupation } from './occupation.js'
import { mineDoor } from './foundation.js'
import { DepositSearch, depositsChanged } from './deposits.js'
import { reachable, connectedTo, approachRegions } from './path.js'
import type { GameWorld, Actor, Point } from './model.js'
import { distanceSquared, facing, inside, position, same, stop, terrainSpeed, CELL } from './model.js'
import type { Mission } from './strategy.js'
import {
  placement,
  building,
  gridFor,
  inReach,
  center,
  emitUnit,
  findExit,
  house,
  nearActor,
  facilities,
  occupiedCells,
  groundSurvey,
  Occupants,
  pointKey,
  ring,
  service,
  spec,
  startMining,
  tagged,
} from './base.js'
import { transform } from './production.js'

export function navigate(e: Actor, target: Point) {
  const order = e.parts.order
  if (order.kind === 'move' && same(order.destination, target)) return
  // A new waypoint invalidates the remaining route, not a step already
  // under way. The pathfinder checks this edge again against live obstacles.
  const step =
    order.kind === 'move' && (e.parts.motor.next || !same(position(e), target)) ? e.parts.motor : null
  stop(e)
  if (step) e.parts.motor = step
  service(e).blocked = 0
  if (step || !same(position(e), target))
    e.parts.order = {
      kind: 'move',
      destination: { x: target.x, y: target.y, ...(target.under ? { under: true as const } : {}) },
    }
}

function fieldGrowth(w: GameWorld) {
  const options = w.rules.map.match!,
    rules = w.rules.strategy!
  if (!options.grow || w.tick === 0) return
  const eco = w.globals.economy!
  const grow = rules.growth && !(w.tick % rules.growth)
  const spread = rules.spread && !(w.tick % rules.spread)
  const chance = rules.timing?.mineChance
  const vents: Point[] = []
  if (rules.mineDelay && chance) {
    // TIBTRE samples AnimationProbability once per idle frame. The SHP
    // contains the animation followed by its shadow frames.
    for (const vent of options.mines) {
      const key = pointKey(w, vent)
      const due = eco.mineDue?.[key]
      if (due !== undefined) {
        if (due > w.tick) continue
        delete eco.mineDue![key]
        vents.push(vent)
      } else if (w.random.below('ore:vent', 1000000) < chance)
        (eco.mineDue ??= {})[key] = w.tick + rules.mineDelay
    }
  } else if (rules.mineDelay && !(w.tick % rules.mineDelay)) vents.push(...options.mines)
  if (!grow && !spread && !vents.length) return
  const fields = eco.deposits
  depositsChanged(fields)
  const taken = groundSurvey(w)
  function seed(origin: Point, radius: number, domain: string, amount = 1) {
    const choices = [...ring(origin, 1, 1, radius)].filter((p) => {
      if (!inside(w.rules.map, p)) return false
      const key = pointKey(w, p),
        tile = w.rules.map.tiles[p.y]![p.x]!
      return !fields[key] && !taken.has(key) && !!w.rules.terrain[tile]!.fertile
    })
    if (!choices.length) return false
    const p = choices[w.random.below(domain, choices.length)]!
    fields[pointKey(w, p)] = { ...p, kind: 'ore', amount: Math.min(rules.capacity, amount) }
    return true
  }
  const original = grow || spread ? Object.values(fields) : []
  for (const f of original) {
    if (f.kind === 'gem') continue
    if (grow && f.amount < rules.capacity) f.amount++
    if (spread && f.amount === rules.capacity && w.random.below('ore:spread', 16) === 0)
      seed(f, 1, 'ore:scatter')
  }
  for (const vent of vents) {
    const amount = rules.timing?.mineYield ?? 1
    const radius = chance ? 1 : 3
    for (let r = 1; r <= radius; r++)
      if (seed(vent, r, 'ore:mine', amount)) {
        w.emit('ore:spawned', { x: vent.x, y: vent.y, owner: 0 })
        break
      } else if (r === radius) {
        const patch = (chance ? [1] : [1, 2, 3])
          .flatMap((radius) => [...ring(vent, 1, 1, radius)])
          .map((at) => fields[pointKey(w, at)])
          .find((f) => f && f.kind === 'ore' && f.amount < rules.capacity)
        if (patch) {
          patch.amount = Math.min(rules.capacity, patch.amount + amount)
          w.emit('ore:spawned', { x: vent.x, y: vent.y, owner: 0 })
        }
      }
  }
}

// A vehicle claims a whole cell. Workers can mine from its three
// infantry subcells at the same time, including on the last ore tile.
function reserveOre(w: GameWorld, reserved: Map<number, number>, e: Actor, target: Point) {
  const k = pointKey(w, target)
  const slots = w.rules.strategy?.timing?.slaveMiner && tagged(w.rules, e.type, 'worker') ? 1 : 3
  reserved.set(k, (reserved.get(k) ?? 0) + slots)
}
function selectDeposit(
  w: GameWorld,
  e: Actor,
  reserved: Map<number, number>,
  search: DepositSearch,
  p = position(e),
) {
  const s = service(e),
    def = w.rules.units[e.type]!
  const slave = tagged(w.rules, e.type, 'worker'),
    home = slave ? w.get(s.factory) : null
  const busy = groundSurvey(w, e.id)
  const map = w.rules.map
  const staticAccess = reachable(surface(w), def.movement)
  const connected =
    w.tick < s.avoidUntil
      ? connectedTo(surface(w), def.movement, [p], (k) => busy.has(k))
      : (at: Point) => staticAccess(p, at)
  const fields = w.globals.economy!.deposits
  const cfg = w.rules.strategy!
  // 0x6af769 uses the same square-ring scan as a harvester. A
  // worker measures from its own position on the manager's poll.
  const scan =
    home && cfg.timing?.slaveMiner
      ? cfg.timing.slaveMiner.slaveScan
      : !slave && !spec(w, e).worker
        ? s.cargo
          ? cfg.timing?.tiberiumShortScan
          : cfg.timing?.tiberiumLongScan
        : undefined
  let winner = Infinity,
    score = Infinity,
    richest = -1,
    first = Infinity
  function consider(k: number) {
    const field = fields[k]
    const shared = home && cfg.timing?.slaveMiner
    if (!field || (reserved.get(k) ?? 0) >= (shared ? 3 : 1)) return
    if (busy.has(k)) {
      if (!shared) return
      let found = 0
      for (const other of w.entities()) {
        if (other.id === e.id || !same(position(other), field)) continue
        if (other.owner !== e.owner || spec(w, other).group !== 'infantry' || ++found >= 3) return
      }
      if (!found) return
    }
    if (w.tick < s.avoidUntil && s.avoid === k) return
    if (scan) {
      // 0x4dd0a0: always take the current cell. Search square rings
      // strictly inside the scan radius, then keep the richest reachable
      // tile on the first non-empty ring (0x485020). For ties the native
      // loop checks north, south, west, east at each successive offset.
      const x = field.x - p.x,
        y = field.y - p.y
      const r = Math.max(Math.abs(x), Math.abs(y))
      if (r >= scan || r > score) return
      const worth = (field.amount + 1) * (field.kind === 'gem' ? cfg.gemValue : cfg.oreValue)
      const index = Math.min(
        Math.abs(y) === r ? 4 * (x + r) + Number(y > 0) : Infinity,
        Math.abs(x) === r ? 4 * (y + r) + 2 + Number(x > 0) : Infinity,
      )
      if (r === score && (worth < richest || (worth === richest && index >= first))) return
      if (!connected(field)) return
      score = r
      richest = worth
      first = index
      winner = k
      return
    }
    const value =
      distanceSquared(p, field) / (CELL * CELL) +
      (field.kind === 'gem' ? 0 : 12) -
      Math.min(6, field.amount)
    // Numeric keys were visited in ascending order in a full scan.
    if (value > score || (value === score && k >= winner)) return
    if (
      home &&
      distanceSquared(position(home), field) > ((cfg.timing?.slaveMiner?.slaveScan ?? 14) * CELL) ** 2
    )
      return
    if (
      spec(w, e).worker &&
      cfg.timing?.slaveMiner &&
      distanceSquared(p, field) > (cfg.timing.slaveMiner.longScan * CELL) ** 2
    )
      return
    if (!connected(field)) return
    score = value
    winner = k
  }
  // A gem can improve its distance score by at most six. Search near
  // the miner first, including ties. Check the nearest patches
  // for distant, exhausted or disconnected fields.
  // Keep the last productive tile across a refinery visit. A depleted,
  // occupied or unreachable tile falls back to the ordinary scan.
  const priority = home ? service(home).oreTarget : scan && !s.cargo ? s.oreTarget : undefined
  if (!home && scan) delete s.oreTarget
  if (priority) {
    consider(pointKey(w, priority))
    if (winner !== Infinity) return { ...priority }
  }
  consider(pointKey(w, p))
  if (scan) {
    // An unoccupied ore tile can be diagonal. DepositSearch bounds
    // use squared Euclidean distances, so include the square's corners.
    if (winner === Infinity) search.visit(p, () => 2 * Math.min(scan - 1, score) ** 2, consider)
    const best = fields[winner]
    return best ? { x: best.x, y: best.y } : null
  }
  let r = 0
  while (r < 12 && (r + 1) ** 2 - 6 <= score) {
    r++
    for (const at of ring(p, 1, 1, r)) if (inside(map, at)) consider(pointKey(w, at))
  }
  if ((r + 1) ** 2 - 6 <= score) search.visit(p, () => score + 6, consider)
  const best = fields[winner]
  return best ? { x: best.x, y: best.y } : null
}

// SlaveManager polls absolute deadlines on a global ten-frame clock.
// If a load completed on a poll, that poll has already happened.
function nextPoll(tick: number, rate: number) {
  return (Math.floor(tick / rate) + 1) * rate
}
// Three quarter-cell exits give different five-way scatter cones
// (0x51D2F3..0x51D390). These are the resulting bearings after the
// north-west and west foundation cells are excluded. North is the
// private passage. Other workers can leave for the same cell.
const scatterBearings: Record<number, readonly number[]> = {
  2: [4, 0, 1, 2, 3],
  3: [3, 4, 5, 0, 2],
  4: [1, 2, 3, 4, 5],
}
function mineExit(w: GameWorld, mine: Actor, type: string, slot: number, ignore = 0) {
  const origin = position(mine),
    start = center(w.rules, mine),
    box = spec(w, mine)
  const movement = w.rules.units[type]!.movement
  const busy = groundSurvey(w, ignore)
  const direction = scatterBearings[slot]![w.random.below('harvest:scatter', 5)]!
  const exits = [...ring(origin, box.width, box.height)].filter(
    (p) => distanceSquared(start, p) <= 2 * CELL * CELL,
  )
  const north = { x: start.x, y: start.y - 1 }
  if (mineDoor(origin, box, north)) exits.push(north)
  // Scan clockwise from the rolled bearing if terrain or another unit
  // prevents the step. Reserve distinct slots even during a second wave.
  const priority = (p: Point) => (facing(start, p) - direction + 8) % 8
  for (const at of exits.sort((a, b) => priority(a) - priority(b))) {
    if (!terrainSpeed(surface(w), movement, at)) continue
    if (!busy.has(pointKey(w, at))) return at
    const others = w
      .roster()
      .filter(
        (e) =>
          e.id !== ignore &&
          same(position(e), at) &&
          w.rules.units[e.type]!.movement !== 'air' &&
          !e.parts.missile &&
          !service(e).lift,
      )
    const door = same(at, north)
    if (
      (door || others.length > 0) &&
      others.every(
        (a) =>
          a.id === mine.id ||
          (a.owner === mine.owner &&
            spec(w, a).group === 'infantry' &&
            service(a).subcell !== slot &&
            (!door || service(a).factory === mine.id)),
      )
    )
      return at
  }
  return findExit(w, origin, type, box, 3, ignore)
}
// 0x48138a chooses one of four rotations, then 0x48136e skips
// the centre. A free exit thus prefers slot 2 in two of the four rolls.
function dispatchSlot(w: GameWorld, mine: Actor) {
  const start = center(w.rules, mine)
  let occupied = 0
  for (const a of w.entities()) {
    const s = a.parts.service
    if (!s?.mineExiting || s.factory !== mine.id || !s.walk) continue
    const p = position(a),
      base = infantryOffset(s.subcell)
    if ((p.x - start.x) * 256 + s.walk.x === base.x && (p.y - start.y) * 256 + s.walk.y === base.y)
      occupied |= 1 << s.subcell
  }
  const rotation = w.random.below('harvest:slot', 4)
  for (let n = 0; n < 4; n++) {
    const slot = 1 + ((rotation + n) % 4)
    if (slot !== 1 && !(occupied & (1 << slot))) return slot
  }
  return 0
}

function walkOut(w: GameWorld, e: Actor, mine: Actor) {
  const start = center(w.rules, mine),
    p = position(e),
    s = service(e)
  if (distanceSquared(start, p) > 2 * CELL * CELL) {
    s.workAt = w.tick + workerTravel(w, e, start, p)
    return
  }
  const offset = infantryOffset(s.subcell)
  s.walk = {
    slot: s.subcell,
    x: (start.x - p.x) * 256 + offset.x,
    y: (start.y - p.y) * 256 + offset.y,
    wait: false,
  }
  s.mineExiting = true
  s.facing = facing(start, p)
}

function workerTravel(w: GameWorld, e: Actor, from: Point, to: Point) {
  const speed = w.rules.units[e.type]!.speed
  const dx = to.x - from.x,
    dy = to.y - from.y
  const x = Math.abs(dx),
    y = Math.abs(dy),
    origin = { x: 0, y: 0 }
  const diagonal = Math.min(x, y),
    axis = Math.abs(x - y)
  const step = (x: number, y: number) => entryDuration(origin, { x, y }, speed)
  return axis * step(x > y ? dx : 0, x > y ? 0 : dy) + diagonal * step(dx, dy)
}

// The final one or two strides lead onto a solid foundation. Keep the
// exterior cell reserved until the worker disappears inside the mine,
// and expose the same lepton offsets as for a normal infantry step.
function enterMine(
  w: GameWorld,
  e: Actor,
  mine: Actor,
  m: Extract<Mission, { kind: 'gather' }>,
  rate: number,
) {
  const s = service(e),
    p = position(e),
    door = center(w.rules, mine)
  const walk = (s.walk ??= { ...infantryOffset(s.subcell), slot: s.subcell, wait: true })
  if (m.phase !== 'unloading') {
    stop(e)
    m.phase = 'unloading'
    const dx = door.x - p.x,
      dy = door.y - p.y
    // The west wall diverts the last diagonal round the south corner.
    m.target =
      dx === 2 && !dy
        ? { x: door.x - 1, y: door.y + 1 }
        : Math.max(Math.abs(dx), Math.abs(dy)) > 1
          ? { x: p.x + Math.sign(dx), y: p.y + Math.sign(dy) }
          : door
    walk.wait = true
    // A moving neighbour can still own the old logical subcell.
    // Finish from the physical slot just reached, including on a pass.
    walk.slot ||= s.subcell
    s.facing = facing(p, m.target)
  }
  const to = m.target
  if (!to) return true
  const speed = Math.max(2, Math.trunc(w.rules.units[e.type]!.speed / 100))
  if (walkStep(walk, p, to, speed)) {
    // walkStep normally rebases on occupation.move. Here the reservation
    // stays outside even when a worker passes a second foundation cell.
    walk.x += (to.x - p.x) * 256
    walk.y += (to.y - p.y) * 256
    if (same(to, door)) {
      m.target = null
      s.workAt = nextPoll(w.tick, rate)
    } else {
      m.target = door
      s.facing = facing(to, door)
    }
  }
  return false
}

// Only a mover with an existing reservation or a miner being updated
// in this phase can claim a bay. Recheck the live task and motor each
// time. Revert to the live roster on worker spawns and transformations.
type DockTraffic = { roster: readonly Actor[]; candidates: Actor[] }

function dock(w: GameWorld, e: Actor, m: Extract<Mission, { kind: 'gather' }>, traffic: DockTraffic) {
  const s = service(e),
    p = position(e),
    def = w.rules.units[e.type]!
  const slave = tagged(w.rules, e.type, 'worker')
  const connected = reachable(surface(w), def.movement),
    chrono = tagged(w.rules, e.type, 'chrono')
  // Reserve only the final approach. Vehicles still crossing the map
  // cannot monopolise the platform. Recheck before relocating a miner.
  let occupied: Occupation['ground'] | undefined
  let accessible: ((at: Point) => boolean) | undefined
  if (!slave && !chrono && s.blocked >= 3) {
    occupied = new Occupation(w).ground
    occupied.delete(pointKey(w, p))
    accessible = connectedTo(surface(w), def.movement, [p], occupied)
  }
  let bay: Point | undefined
  let depot: Actor | undefined,
    distance = Infinity
  const manager = slave && w.get(s.factory)
  for (const b of slave ? (manager ? [manager] : []) : facilities(w).refineries) {
    if (
      b.parts.service?.sale ||
      (b.parts.service?.frozenUntil ?? 0) > w.tick ||
      (b.parts.service?.buildUntil ?? 0) > w.tick ||
      (b.parts.service?.disabledUntil ?? 0) > w.tick
    )
      continue
    const requested = b.id === m.depot && allied(w.rules, e.owner, b.owner)
    if (!requested && b.owner !== e.owner) continue
    // The slave manager belongs to both chassis. Only its own workers
    // can enter the vehicle. Ordinary miners still require a refinery.
    if (slave && !spec(w, b).worker) continue
    const offset = spec(w, b).unload
    const platform = offset && { x: position(b).x + offset.x, y: position(b).y + offset.y }
    // Legacy scenarios with no platform definition use perimeter delivery.
    if (!slave && !platform && w.rules.strategy!.timing) continue
    const d = distanceSquared(p, platform ?? nearActor(w, p, b))
    if (!requested && d >= distance) continue
    if (platform) {
      if (!terrainSpeed(surface(w), def.movement, platform)) continue
      if (!same(p, platform)) {
        if (!chrono && (!connected(p, platform) || (accessible && !accessible(platform)))) continue
        // Only blocked miners need a complete navigation mask.
        if (occupied ? occupied.has(pointKey(w, platform)) : groundOccupied(w, platform)) continue
        let taken = false
        const roster = w.roster()
        for (const other of roster === traffic.roster ? traffic.candidates : roster) {
          if (other.id === e.id || other.parts.missile) continue
          const task = other.parts.service?.mission
          if (
            (!other.parts.motor.next && task?.kind !== 'gather') ||
            w.rules.units[other.type]!.movement === 'air'
          )
            continue
          // Give a truck already at the door the next slot. A distant
          // claimant otherwise reserves the bay for its entire approach
          // and sends the nearer truck back into oncoming traffic.
          const waiting =
            !chrono &&
            d > CELL * CELL &&
            task?.kind === 'gather' &&
            task.returning &&
            position(other).x === platform.x + 1 &&
            position(other).y === platform.y &&
            (!task.depot || task.depot === b.id) &&
            !service(other).yielding &&
            service(other).blocked < 3 &&
            service(other).disabledUntil <= w.tick &&
            service(other).frozenUntil <= w.tick &&
            (other.owner === e.owner || task.depot === b.id)
          if (
            waiting ||
            (other.parts.motor.next && same(other.parts.motor.next, platform)) ||
            (task?.kind === 'gather' &&
              task.phase === 'docking' &&
              task.target &&
              same(task.target, platform) &&
              service(other).blocked < 3 &&
              service(other).disabledUntil <= w.tick &&
              service(other).frozenUntil <= w.tick)
          ) {
            taken = true
            break
          }
        }
        if (taken) continue
      }
    } else if (
      ![...ring(position(b), spec(w, b).width, spec(w, b).height)].some((at) => connected(p, at))
    )
      continue
    bay = platform
    depot = b
    if (requested || !d) break
    distance = d
  }
  // A blocked allied refinery remains eligible after the waiting period.
  if (depot && depot.id !== m.depot) delete m.depot
  if (!depot) {
    delete m.phase
    m.target = null
    stop(e)
    s.workAt = w.tick + 30
    return
  }
  const rules = w.rules.strategy!
  const timing = rules.timing
  function beginUnload(at: Point) {
    m.target = { ...at }
    if (timing) m.phase = 'unloading'
    let dock = 0
    if (timing && chrono) {
      dock = timing.chronoDockDelay
      // Teleporting retains the incoming heading. Enter polls again
      // while the hull aligns with the east-facing refinery platform.
      const rate = spec(w, e).turnRate
      const hull = s.hull ?? s.facing * 32
      if (rate && hull !== 64 && timing.dockRequestDelay) {
        const turn = Math.floor(Math.abs(((64 - hull + 384) % 256) - 128) / rate)
        dock += Math.max(1, Math.ceil(turn / timing.dockRequestDelay)) * timing.dockRequestDelay
        s.hull = 64
        s.facing = 2
      }
    } else if (timing) {
      // Deduct the explicit turn on the pad from the docking allowance.
      const rate = spec(w, e).turnRate
      dock = Math.max(0, timing.dockDelay - (bay && rate ? Math.floor(128 / rate) : 0))
    }
    s.workAt = w.tick + (slave && timing ? 1 : dock + rules.unloadDelay)
  }
  if (bay ? same(p, bay) : distanceSquared(p, nearActor(w, p, depot)) <= 2 * CELL * CELL) {
    if (bay && !chrono && timing && s.hull !== 64) {
      // A side approach (or a manual return from the pad) still has
      // to finish turning before the unloading animation can start.
      stop(e)
      const hull = s.hull ?? s.facing * 32
      const delta = ((64 - hull + 384) % 256) - 128
      s.hull =
        (hull + Math.sign(delta) * Math.min(spec(w, e).turnRate ?? 128, Math.abs(delta)) + 256) % 256
      s.facing = ((s.hull + 16) >>> 5) & 7
      if (s.hull !== 64) return
    }
    if (slave && timing?.slaveMiner) {
      if (!enterMine(w, e, depot, m, timing.slaveMiner.managerRate)) return
    } else if (
      (timing && m.phase !== 'unloading') ||
      !m.target ||
      !same(m.target, p) ||
      e.parts.order.kind !== 'idle'
    ) {
      stop(e)
      beginUnload(p)
      return
    }
    // An explicit delivery to an allied refinery supports its owner.
    const h = house(w, depot.owner)
    // Each ore purifier adds its bonus, even in a power deficit.
    // A second captured purifier stacks additively with the first.
    const grid = gridFor(w, depot.owner)
    const count = timing ? grid.purifiers : Number(grid.providers.has('purifier'))
    const multiplier = 100 + count * rules.purifierBonus
    const batch = w.rules.strategy!.depositUnitsPerLoad ?? 1
    const fraction = (s.creditRemainder ?? 0) + (h.oreRemainder ?? 0)
    // The refinery debits each resource type in turn. A mixed load
    // pays the ore first and keeps the gems aboard for the next cycle.
    const retained = timing && s.gemCargo && s.gemCargo < s.cargo && !slave ? s.gemCargo : 0
    const value = s.cargoValue - retained * rules.gemValue + Math.floor(fraction / batch)
    if (fraction % batch) h.oreRemainder = fraction % batch
    else delete h.oreRemainder
    delete s.creditRemainder
    // All active purifiers contribute before the payout is floored.
    let amount = Math.floor((value * multiplier) / 100)
    const link = service(depot).siphon,
      disc = link && link.until > w.tick ? w.get(link.source) : undefined
    if (
      // A native deposit is credited in full, even under a disc. The
      // independent periodic transfer is accounted for by siphon().
      !timing &&
      disc?.owner &&
      disc.owner !== depot.owner &&
      disc.parts.order.kind === 'attack' &&
      disc.parts.order.target === depot.id
    ) {
      const stolen = Math.floor(amount / 2)
      house(w, disc.owner).credits += stolen
      amount -= stolen
    }
    h.credits += amount
    h.harvested += amount
    // A recall also boards workers who did not get a bale.
    if (!slave || s.cargo) w.emit('harvest:delivered', { owner: depot.owner, entity: e.id, amount, ...p })
    s.blocked = 0
    s.cargo = retained
    delete s.partialLoad
    s.cargoValue = retained * rules.gemValue
    if (retained) {
      s.workAt = w.tick + Math.max(1, rules.unloadDelay - 1)
      return
    }
    delete s.gemCargo
    if (slave && timing?.slaveMiner) {
      const step = timing.slaveMiner.managerRate
      const rest = spec(w, depot).slaveReload ?? 25
      delete s.walk
      s.workAt = s.mineRestUntil = w.tick + Math.max(1, Math.ceil(rest / step)) * step
    } else s.workAt = w.tick + (slave && timing ? 1 : (timing?.departureDelay ?? 2))
    delete m.phase
    delete m.depot
    m.returning = false
    m.target = null
    if (s.plan) s.mission = null
    return
  }
  if (
    m.target &&
    s.blocked < 3 &&
    e.parts.order.kind === 'move' &&
    (bay
      ? same(m.target, bay)
      : distanceSquared(m.target, nearActor(w, m.target, depot)) <= 2 * CELL * CELL)
  )
    return
  if (bay) {
    // The truck parks outside the refinery before asking for access to
    // the unloading ramp. A chrono miner requests access from the field.
    if (timing?.dockRequestDelay && m.phase !== 'docking') {
      s.workAt = w.tick + timing.dockRequestDelay + Number(chrono)
      if (!chrono) {
        const entry = { x: bay.x + 1, y: bay.y }
        if (
          !same(p, entry) &&
          inside(w.rules.map, entry) &&
          connected(p, entry) &&
          !groundSurvey(w, e.id).has(pointKey(w, entry))
        ) {
          m.target = entry
          navigate(e, entry)
          return
        }
      }
      m.phase = 'docking'
      m.target = bay
      return
    }
    if (chrono) {
      s.blocked = 0
      m.target = bay
      stop(e)
      shedParasite(w, e)
      e.parts.position = bay
      w.emit('unit:teleport', {
        owner: e.owner,
        entity: e.id,
        unit: e.type,
        fromX: p.x,
        fromY: p.y,
        ...bay,
      })
      beginUnload(bay)
    } else {
      m.target = bay
      navigate(e, bay)
    }
    return
  }
  const door = slave && timing?.slaveMiner ? center(w.rules, depot) : undefined
  // A worker can share an approach tile with two others. Using the
  // vehicle occupancy mask here would force a detour before navigation.
  const busy = door ? dockingObstacles(w, e, depot) : groundSurvey(w, e.id)
  const entries = [...ring(position(depot), spec(w, depot).width, spec(w, depot).height)]
    .filter(
      (at) =>
        terrainSpeed(surface(w), def.movement, at) &&
        !busy.has(pointKey(w, at)) &&
        (chrono || connected(p, at)),
    )
    .sort((a, b) => {
      // Start a diagonal toward the inner corner when the two routes
      // have the same number of steps, even on a north-side approach.
      if (door) {
        const steps = (q: Point) => Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y))
        return (
          steps(a) - steps(b) ||
          distanceSquared(a, door) - distanceSquared(b, door) ||
          distanceSquared(a, p) - distanceSquared(b, p)
        )
      }
      return distanceSquared(a, p) - distanceSquared(b, p)
    })
  const paths =
    entries.length && s.blocked >= 3 && !chrono
      ? connectedTo(surface(w), def.movement, [p], (key) => busy.has(key))
      : null
  const destination = paths ? entries.find(paths) : entries[0]
  if (!destination) {
    s.workAt = w.tick + 10
    return
  }
  m.target = destination
  navigate(e, destination)
}

// A slave mine seeks a whole dry foundation beside the chosen ore.
// On clear ground 0x6b0300 returns the site immediately north of it.
// Alternative origins must still be reachable and free when it arrives.
function mineSite(w: GameWorld, e: Actor, type: string, field: Point) {
  const def = w.rules.strategy!.products[type]!,
    p = position(e)
  const mover = building(spec(w, e)) ? spec(w, e).deploy : e.type
  const connected = reachable(surface(w), w.rules.units[mover]!.movement)
  const ok = (at: Point) =>
    inside(w.rules.map, at) && connected(p, at) && placement(w, e.owner, type, at, e.id, true)
  const front = { x: field.x, y: field.y - def.height }
  if (ok(front)) return front
  for (let radius = 1; radius <= 6; radius++) {
    const sites = [...ring(field, 1, 1, radius)].sort(
      (a, b) => distanceSquared(a, front) - distanceSquared(b, front),
    )
    for (const at of sites) if (ok(at)) return at
  }
  return null
}

// A worker can enter the resource cell before reaching its standing
// slot. At 0x6af8a4 the manager requests Harvest on that first poll.
function requestDig(w: GameWorld, e: Actor, m: Extract<Mission, { kind: 'gather' }>, rate: number) {
  if (!m.target || m.phase || w.tick % rate) return
  // A long diagonal may still be in progress on the second request.
  if (m.digAt !== undefined && w.tick - m.digAt < 3 * rate) return
  const at = workerCell(e)
  if (same(at, m.target)) m.digAt = w.tick
}
function workerCell(e: Actor) {
  const p = position(e),
    walk = service(e).walk
  return {
    x: p.x + Math.floor(((walk?.x ?? 0) + 128) / 256),
    y: p.y + Math.floor(((walk?.y ?? 0) + 128) / 256),
  }
}

function harvest(
  w: GameWorld,
  e: Actor,
  m: Extract<Mission, { kind: 'gather' }>,
  reserved: Map<number, number>,
  search: DepositSearch,
  workerSteps: boolean,
  traffic: DockTraffic,
) {
  const p = position(e),
    s = service(e),
    d = spec(w, e),
    rules = w.rules.strategy!
  const manager =
    d.harvestRate && tagged(w.rules, e.type, 'worker') ? rules.timing?.slaveMiner?.managerRate : undefined
  if (
    s.workAt > w.tick &&
    !(
      manager &&
      m.phase === 'loading' &&
      m.target &&
      !(w.tick % manager) &&
      !w.globals.economy!.deposits[pointKey(w, m.target)]
    )
  )
    return
  if (d.worker && building(d)) return
  // Moving a truck out of a bottleneck cancels its return mission, but
  // leaves the load aboard. A fresh harvest order must unload it first.
  // A partially filled final slot still has room for more ore.
  if (!m.returning && !s.partialLoad && s.cargo >= Math.max(1, d.storage)) {
    if (m.target && !manager) s.oreTarget = m.target
    m.target = null
    m.returning = true
    delete m.phase
  }
  if (m.returning) {
    if (m.phase === 'finishing') delete m.phase
    dock(w, e, m, traffic)
    return
  }
  const fields = w.globals.economy!.deposits
  if (m.target && (!fields[pointKey(w, m.target)] || s.blocked >= 3)) {
    if (s.blocked >= 3) {
      s.avoid = pointKey(w, m.target)
      s.avoidUntil = w.tick + 150
    }
    delete m.phase
    delete m.deployAt
    delete m.digAt
    m.target = null
    s.blocked = 0
    stop(e)
    if (manager) {
      s.workAt = nextPoll(w.tick, manager)
      return
    }
  }
  if (!m.target) {
    m.target = selectDeposit(w, e, reserved, search)
    if (m.target) reserveOre(w, reserved, e, m.target)
  }
  if (!m.target) {
    if (s.cargo) {
      delete m.phase
      m.returning = true
      if (rules.timing && !d.harvestRate) s.workAt = w.tick + 1
      else dock(w, e, m, traffic)
    } else {
      // The last load may exhaust the field. Clear the ramp even if
      // there is no new harvest order to pull the truck off it.
      if (!d.worker && !d.harvestRate) {
        for (const b of w.entities()) {
          const offset = spec(w, b).unload
          if (!offset || p.x !== position(b).x + offset.x || p.y !== position(b).y + offset.y) continue
          const out = findExit(w, position(b), e.type, spec(w, b), 2, e.id)
          if (out) {
            navigate(e, out)
            s.yielding = true
          }
          break
        }
      }
      s.workAt = w.tick + 30
    }
    return
  }
  const key = pointKey(w, m.target)
  if (d.worker && d.deploy) {
    if (s.cooldown > w.tick) return
    s.oreTarget = m.target
    const mine = rules.timing?.slaveMiner
    if (mine) {
      if (e.parts.order.kind === 'move' && s.blocked < 3) return
      const at = mineSite(w, e, d.deploy, m.target)
      if (at) {
        if (!same(p, at)) {
          delete m.deployAt
          navigate(e, at)
        } else if (m.deployAt !== undefined || w.tick % mine.managerRate === 0) {
          const desired = (d.deployFacing ?? 0) * 32
          const hull = s.hull ?? s.facing * 32
          const delta = ((desired - hull + 384) % 256) - 128,
            rate = d.turnRate ?? 1
          m.deployAt ??= w.tick + Math.floor(Math.abs(delta) / rate)
          s.hull = (hull + Math.sign(delta) * Math.min(rate, Math.abs(delta)) + 256) % 256
          s.facing = ((s.hull + 16) >>> 5) & 7
          if (w.tick >= m.deployAt) transform(w, e, d.deploy)
        }
        return
      }
      s.avoid = key
      s.avoidUntil = w.tick + mine.kickFrameDelay
      m.target = null
      s.workAt = w.tick + mine.managerRate
      return
    }
    if (
      distanceSquared(p, m.target) <= ((e.parts.order.kind === 'move' ? 3 : 6) * CELL) ** 2 &&
      !transform(w, e, d.deploy)
    )
      return
    if (e.parts.order.kind === 'move' && s.blocked < 3) return
    // Route to a reachable dry foundation, never to the ore itself.
    const connected = reachable(surface(w), w.rules.units[e.type]!.movement)
    const site = w.rules.strategy!.products[d.deploy]!
    for (let r = 1; r <= 6; r++) {
      const origins = [...ring(m.target, 1, 1, r)].sort(
        (a, b) => distanceSquared(a, p) - distanceSquared(b, p),
      )
      for (const origin of origins) {
        if (!placement(w, e.owner, d.deploy, origin, e.id, true)) continue
        const at = { x: origin.x + Math.floor(site.width / 2), y: origin.y + Math.floor(site.height / 2) }
        if (connected(p, at)) {
          navigate(e, at)
          return
        }
      }
    }
    s.avoid = key
    s.avoidUntil = w.tick + 150
    m.target = null
    s.workAt = w.tick + 30
    return
  }
  if (manager) {
    // Cancelling a step can leave the worker physically in the neighbouring
    // cell. If its next ore claim is the cell it still occupies, navigate()
    // has no edge to traverse and the manager will never see it arrive.
    // Walk back to the reserved subcell using the ordinary infantry stride.
    if (
      workerSteps &&
      s.walk &&
      !s.walk.shift &&
      e.parts.order.kind === 'idle' &&
      !e.parts.motor.next &&
      same(p, m.target) &&
      !same(workerCell(e), p)
    ) {
      s.walk.slot = s.subcell
      s.walk.shift = true
    }
    requestDig(w, e, m, manager)
  }
  if (!same(p, m.target)) {
    navigate(e, m.target)
    if (rules.timing?.dockRequestDelay && !d.harvestRate && m.phase !== 'loading') {
      // Seek checks for arrival at the Harvest mission rate. During
      // an active dig the one-frame checks continue between tiles.
      s.workAt = w.tick + rules.timing.dockRequestDelay
    }
    return
  }
  // Vehicle harvest animations precede the first bale too. Workers use
  // HarvestRate between individual bales and take the first on arrival.
  if (rules.timing && !d.harvestRate && m.phase !== 'loading') {
    m.phase = 'loading'
    s.workAt = w.tick + rules.loadDelay
    return
  }
  let retry: number | undefined
  if (manager && m.phase !== 'loading') {
    if (m.digAt === undefined) return
    // 0x6af9bd checks the current mission. A still-moving worker gets
    // sent back through search -> move -> harvest. If it finishes the
    // step before the new move, both harvest orders can yield a bale.
    const elapsed = w.tick - m.digAt
    if (elapsed > manager && elapsed < 3 * manager) {
      retry = m.digAt + 3 * manager
      if (elapsed >= 2 * manager) {
        s.workAt = retry
        return
      }
    }
    delete m.digAt
    m.phase = 'loading'
  }
  const field = fields[key]!
  // At stage zero the ore overlay is still on the map. A worker's
  // next harvest attempt clears it without paying a phantom bale.
  if (!field.amount) {
    delete fields[key]
    depositsChanged(fields, key)
    m.target = null
    if (manager) {
      delete m.phase
      s.workAt = nextPoll(w.tick, manager) + manager
    } else s.workAt = w.tick + 1
    return
  }
  // The hold is measured in loads. Share an incomplete load between
  // adjacent deposits and carry fractional credits across deliveries.
  const batch = rules.depositUnitsPerLoad ?? 1
  const partial = s.partialLoad ?? 0
  const taken = Math.min(batch - partial, field.amount)
  const value =
    taken * (field.kind === 'gem' ? rules.gemValue : rules.oreValue) + (s.creditRemainder ?? 0)
  if (!partial) s.cargo++
  if (rules.timing && batch === 1 && field.kind === 'gem') s.gemCargo = (s.gemCargo ?? 0) + 1
  if (taken + partial < batch) s.partialLoad = taken + partial
  else delete s.partialLoad
  s.cargoValue += Math.floor(value / batch)
  if (value % batch) s.creditRemainder = value % batch
  else delete s.creditRemainder
  const delay = d.harvestRate
    ? rules.timing
      ? d.harvestRate
      : Math.ceil(d.harvestRate / Math.max(1, d.storage))
    : rules.loadDelay
  s.workAt = w.tick + Math.ceil((delay * taken) / batch)
  if (retry !== undefined) s.workAt = Math.min(s.workAt, retry)
  field.amount -= taken
  if (!field.amount && !manager) {
    // The check for the exhausted tile already spent one load cycle.
    // Keep that credit while the truck moves to its next deposit.
    delete fields[key]
    m.target = null
  }
  depositsChanged(fields, key)
  if (!s.partialLoad && s.cargo >= Math.max(1, d.storage)) {
    if (rules.timing) {
      // A full vehicle completes its final animation, then advances the
      // mission one frame later. Workers return at the next manager poll.
      if (!d.harvestRate && field.amount > 0) s.oreTarget = { x: p.x, y: p.y }
      // If a repeated order is already queued at capacity, the manager
      // must get back to Harvest before it can send the worker home.
      s.workAt =
        d.harvestRate && rules.timing.slaveMiner
          ? nextPoll(retry ?? w.tick, rules.timing.slaveMiner.managerRate)
          : d.harvestRate
            ? w.tick + 1
            : s.workAt + 1
    }
    // The last bale is already in cargo, but the shovel continues to
    // work until the return command takes over at the next mission poll.
    if (rules.timing) m.phase = 'finishing'
    else delete m.phase
    m.returning = true
    m.target = null
  }
}

function workforce(w: GameWorld, e: Actor, search: DepositSearch) {
  const d = spec(w, e),
    s = service(e)
  if (!building(d) || !d.worker || !d.workers || s.cooldown > w.tick || (s.buildUntil ?? 0) > w.tick)
    return
  const mine = w.rules.strategy?.timing?.slaveMiner
  if (mine) {
    if (s.sleeping || s.disabledUntil > w.tick || s.frozenUntil > w.tick) return
    if (s.minePackingAt !== undefined) {
      if (w.tick < s.minePackingAt) return
      transform(w, e, d.deploy, undefined, s.oreTarget)
      return
    }
    if (s.crewCount === undefined && !s.workAt)
      s.workAt =
        Math.ceil(w.tick / mine.managerRate) * mine.managerRate + (w.tick ? 1 : 2) * mine.managerRate
    if (s.workAt > w.tick || w.tick % mine.managerRate) return
  }
  const workers = w.roster().filter((u) => u.type === d.worker && service(u).factory === e.id)
  // Each lost worker has an independent deadline. Packing preserves the
  // deadlines without counting workers recalled into the mine as losses.
  const pending = (s.replacements ?? []).filter((due) => due > w.tick)
  for (let i = workers.length; i < (s.crewCount ?? 0); i++) pending.push(w.tick + d.regen)
  s.replacements = pending
  s.crewCount = workers.length
  if (d.deploy && s.workAt <= w.tick) {
    const fields = w.globals.economy!.deposits
    if (s.oreTarget && !fields[pointKey(w, s.oreTarget)]) delete s.oreTarget
    const home = position(e)
    const candidate = s.oreTarget ?? search.nearest(home, new Set(), 1)[0]
    const target =
      candidate && (!mine || distanceSquared(home, candidate) <= (mine.longScan * CELL) ** 2)
        ? { x: candidate.x, y: candidate.y }
        : undefined
    if (mine) {
      // 0x6b0087 and 0x6b01a3: a long scan can justify folding only
      // if moving the entire mine improves access over the current site.
      const gap = target ? Math.floor(Math.sqrt(distanceSquared(target, home)) / CELL) : Infinity
      if (!target || gap > mine.shortScan) {
        const mobile = w.rules.strategy!.products[d.deploy]!
        const site = target && mobile.deploy ? mineSite(w, e, mobile.deploy, target) : null
        const after =
          site && target ? Math.floor(Math.sqrt(distanceSquared(target, site)) / CELL) : Infinity
        if (!target || after + mine.scanCorrection < gap) {
          if (target) s.oreTarget = target
          else delete s.oreTarget
          s.minePackingAt = w.tick + mine.transformDelay
          s.disabledUntil = s.minePackingAt
          return
        }
      }
      s.workAt = w.tick + mine.managerRate
    } else {
      if (target && distanceSquared(target, nearActor(w, target, e)) > (8 * CELL) ** 2) {
        s.oreTarget = target
        if (!transform(w, e, d.deploy, undefined, target)) return
      }
      s.workAt = w.tick + 60
    }
  }
  // Three exit subcells are available per manager update. Lost
  // workers keep their independent regeneration timers.
  const limit = mine ? Math.min(d.workers, s.crewCount + 3) : d.workers
  while (s.crewCount < limit && s.crewCount + pending.length < d.workers) {
    const slot = mine ? dispatchSlot(w, e) : 0
    if (mine && !slot) break
    const at = mine ? mineExit(w, e, d.worker, slot) : findExit(w, position(e), d.worker, d, 3)
    if (!at) break
    const worker = emitUnit(w, e.owner, d.worker, at)
    service(worker).factory = e.id
    startMining(worker)
    if (mine) {
      service(worker).subcell = slot
      walkOut(w, worker, e)
    }
    s.crewCount++
  }
}

export function economy(w: GameWorld, workerSteps: boolean) {
  fieldGrowth(w)
  const search = DepositSearch.forPhase(w)
  const reserved = new Map<number, number>()
  const miners: Actor[] = []
  const traffic: DockTraffic = { roster: w.roster(), candidates: [] }
  const { profiles } = facilities(w)
  for (let i = 0; i < traffic.roster.length; i++) {
    const e = traffic.roster[i]!
    const s = service(e),
      m = s.mission
    const miner = m?.kind === 'gather' || s.factory || profiles[i]!.product.worker
    if (miner) miners.push(e)
    if (miner || e.parts.motor.next) traffic.candidates.push(e)
    if (m?.kind === 'gather' && !m.returning && m.target) reserveOre(w, reserved, e, m.target)
  }
  // Packing a mine replaces it and can reassign existing workers.
  // New workers begin on the next tick, just as in a world iteration.
  for (const e of miners) {
    if (!w.get(e.id) || !e.owner || service(e).lift) continue
    const s = service(e),
      m = s.mission
    if (spec(w, e).worker) {
      workforce(w, e, search)
      if (!w.get(e.id)) continue
    }
    if (s.factory && tagged(w.rules, e.type, 'worker')) {
      const master = w.get(s.factory)
      if (!master || master.owner !== e.owner) {
        s.mission = null
        s.factory = 0
        delete s.mineRestUntil
        delete s.mineExiting
        delete s.walk
        e.owner = e.parts.control.originalOwner = 0
        stop(e)
        continue
      }
      const mine = w.rules.strategy!.timing?.slaveMiner
      if (mine) {
        if (s.mineRestUntil !== undefined) {
          // Once boarded, a worker stays inside a packed miner even
          // after its reload timer expires. Redeploy before dispatch.
          if (
            !building(spec(w, master)) ||
            service(master).minePackingAt !== undefined ||
            (service(master).buildUntil ?? 0) > w.tick ||
            w.tick < s.mineRestUntil
          )
            continue
          const slot = dispatchSlot(w, master)
          const exit = slot && mineExit(w, master, e.type, slot, e.id)
          if (!exit || !slot) {
            s.mineRestUntil = w.tick + mine.managerRate
            continue
          }
          e.parts.position = exit
          s.subcell = slot
          walkOut(w, e, master)
          delete s.mineRestUntil
          e.parts.health.hp = w.rules.units[e.type]!.hp
          continue
        }
        if (s.mineExiting) {
          const p = position(e),
            speed = Math.max(2, Math.floor(w.rules.units[e.type]!.speed / 100))
          if (m?.kind === 'gather' && !m.returning && !(w.tick % mine.managerRate)) {
            if (!m.target) {
              m.target = selectDeposit(w, e, reserved, search, workerCell(e))
              if (m.target) reserveOre(w, reserved, e, m.target)
            } else requestDig(w, e, m, mine.managerRate)
          }
          if (!walkStep(s.walk!, p, p, speed)) continue
          delete s.mineExiting
          s.workAt = w.tick + 1
          continue
        }
        const host = service(master)
        if (host.minePackingAt !== undefined || !building(spec(w, master))) {
          if (s.yielding || m?.kind !== 'gather') continue
          if (!m.returning) {
            s.mission = { kind: 'gather', target: null, returning: true }
            s.workAt = nextPoll(w.tick, mine.managerRate)
            stop(e)
            continue
          }
          if (w.tick < s.workAt) continue
          // Return starts during folding. Follow a moving host, but
          // never transfer cargo at its old position or while it drives.
          if (
            host.minePackingAt !== undefined ||
            (host.packingUntil ?? 0) > w.tick ||
            master.parts.order.kind === 'move' ||
            master.parts.motor.next
          ) {
            if (m.phase === 'unloading') {
              delete s.walk
              m.target = null
            }
            delete m.phase
            if (distanceSquared(position(master), position(e)) > 2 * CELL * CELL) approach(w, e, master)
            else if (e.parts.order.kind === 'move') stop(e)
            s.workAt = w.tick + mine.managerRate
          } else dock(w, e, m, traffic)
          continue
        }
        if ((host.buildUntil ?? 0) > w.tick) continue
      }
    }
    if (s.frozenUntil <= w.tick && !s.yielding && m?.kind === 'gather')
      harvest(w, e, m, reserved, search, workerSteps, traffic)
  }
}

// Selecting a waypoint leaves positions unchanged until locomotion.
// Disembarking, boarding and deployment can change the footprint sooner.
export class ApproachTraffic {
  private roster: readonly Actor[] | undefined
  private readonly areas = new Map<string, ReturnType<typeof approachRegions>>()
  private ground: Occupants | undefined
  private air: Occupants | undefined
  invalidate() {
    this.roster = undefined
  }
  excluding(w: GameWorld, e: Actor) {
    const roster = w.roster()
    if (this.roster !== roster) {
      this.roster = roster
      this.air = this.ground = undefined
      this.areas.clear()
    }
    const movement = w.rules.units[e.type]!.movement
    const cells =
      movement === 'air' ? (this.air ??= new Occupants(w, true)) : (this.ground ??= new Occupants(w))
    const busy = cells.excluding(e.id)
    const connected = (p: Point) => {
      // Opening a single origin is enough only for a sole, one-cell
      // occupant. Keep the full search for overlapping arrivals and cliffs.
      const d = spec(w, e)
      if (d.width === 1 && d.height === 1 && !busy.has(pointKey(w, p))) {
        let area = this.areas.get(movement)
        if (area === undefined) {
          area = approachRegions(surface(w), movement, cells.keys())
          this.areas.set(movement, area)
        }
        if (area) return area(p)
      }
      return connectedTo(surface(w), movement, [p], busy.has)
    }
    return { has: busy.has, connected }
  }
}

export function approach(
  w: GameWorld,
  e: Actor,
  target: Actor,
  entering = false,
  waiting = false,
  traffic?: ApproachTraffic,
) {
  const s = service(e),
    order = e.parts.order
  if (s.blocked < 3 && order.kind === 'move' && inReach(w, e, order.destination, target)) return
  const d = spec(w, target),
    origin = pointKey(w, position(target)),
    width = w.rules.map.width,
    air = w.rules.units[e.type]!.movement === 'air',
    shared = traffic?.excluding(w, e),
    busy =
      shared ??
      occupiedCells(
        w,
        e.id,
        air,
        s.blocked >= 3
          ? undefined
          : { first: origin - width - 1, last: origin + width * d.height + d.width },
      ),
    p = position(e)
  const cells: Point[] = []
  const terrain = surface(w)
  for (const at of ring(position(target), d.width, d.height)) {
    const c = air ? at : sameLayer(terrain, position(target), at)
    if (
      terrainSpeed(terrain, w.rules.units[e.type]!.movement, c) &&
      !busy.has(routeKey(width, terrain.map.height, c)) &&
      inReach(w, e, c, target)
    )
      cells.push(c)
  }
  if (entering && w.rules.strategy!.timing && building(d) && spec(w, e).group === 'infantry') {
    // The entry order aims at the foundation's centre. Stop pathfinding
    // one step outside the occupied footprint, then walk into the door.
    const c = center(w.rules, target),
      b = position(target)
    const n = Math.max(0, b.x - p.x - 1, p.x - b.x - d.width, b.y - p.y - 1, p.y - b.y - d.height)
    const toward = (v: number, dest: number) => v + Math.max(-n, Math.min(n, dest - v))
    const entry = waiting
      ? { x: b.x + d.width, y: b.y + d.height }
      : { x: toward(p.x, c.x), y: toward(p.y, c.y) }
    cells.sort(
      (a, b) =>
        distanceSquared(a, entry) - distanceSquared(b, entry) ||
        distanceSquared(a, p) - distanceSquared(b, p),
    )
  } else cells.sort((a, b) => distanceSquared(a, p) - distanceSquared(b, p))
  const valid =
    s.blocked >= 3 && cells.length
      ? (shared?.connected(p) ??
        connectedTo(surface(w), w.rules.units[e.type]!.movement, [p], (k) => busy.has(k)))
      : undefined
  const next = valid ? cells.find(valid) : cells[0]
  if (next) navigate(e, next)
  else if (s.blocked >= 3) s.blocked++
  else if (spec(w, e).group === 'aircraft') navigate(e, center(w.rules, target))
}
