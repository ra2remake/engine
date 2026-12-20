import { surface, shedParasite } from './base.js'
import { allied } from './model.js'
import { DepositSearch } from './deposits.js'
import { reachable, connectedTo } from './path.js'
import type { GameWorld, Actor, Point } from './model.js'
import { distanceSquared, inside, position, same, stop, terrainSpeed, CELL } from './model.js'
import type { Mission } from './strategy.js'
import {
  placement,
  building,
  gridFor,
  center,
  emitUnit,
  findExit,
  house,
  nearActor,
  occupiedCells,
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
    e.parts.order = { kind: 'move', destination: { x: target.x, y: target.y } }
}

function fieldGrowth(w: GameWorld) {
  const options = w.rules.map.match!,
    rules = w.rules.strategy!
  if (!options.grow || w.tick === 0) return
  const grow = rules.growth && !(w.tick % rules.growth),
    spread = rules.spread && !(w.tick % rules.spread),
    mine = rules.mineDelay && !(w.tick % rules.mineDelay)
  if (!grow && !spread && !mine) return
  const fields = w.globals.economy!.deposits
  const taken = occupiedCells(w)
  function seed(origin: Point, radius: number, domain: string) {
    const choices = [...ring(origin, 1, 1, radius)].filter((p) => {
      if (!inside(w.rules.map, p)) return false
      const key = pointKey(w, p),
        tile = w.rules.map.tiles[p.y]![p.x]!
      return !fields[key] && !taken.has(key) && !!w.rules.terrain[tile]!.fertile
    })
    if (!choices.length) return false
    const p = choices[w.random.below(domain, choices.length)]!
    fields[pointKey(w, p)] = { ...p, kind: 'ore', amount: 1 }
    return true
  }
  const original = Object.values(fields)
  for (const f of original) {
    if (f.kind === 'gem') continue
    if (grow && f.amount < rules.capacity) f.amount++
    if (spread && f.amount === rules.capacity && w.random.below('ore:spread', 16) === 0)
      seed(f, 1, 'ore:scatter')
  }
  if (mine)
    for (const vent of options.mines) {
      for (let r = 1; r <= 3; r++)
        if (seed(vent, r, 'ore:mine')) {
          w.emit('ore:spawned', { x: vent.x, y: vent.y, owner: 0 })
          break
        } else if (r === 3) {
          const patch = [1, 2, 3]
            .flatMap((radius) => [...ring(vent, 1, 1, radius)])
            .map((at) => fields[pointKey(w, at)])
            .find((f) => f && f.kind === 'ore' && f.amount < rules.capacity)
          if (patch) {
            patch.amount++
            w.emit('ore:spawned', { x: vent.x, y: vent.y, owner: 0 })
          }
        }
    }
}

function selectDeposit(w: GameWorld, e: Actor, reserved: Set<number>, search: DepositSearch) {
  const s = service(e),
    def = w.rules.units[e.type]!,
    p = position(e)
  const slave = tagged(w.rules, e.type, 'worker'),
    home = slave ? w.get(s.factory) : null
  const busy = occupiedCells(w, e.id)
  const map = w.rules.map
  const staticAccess = reachable(surface(w), def.movement)
  const connected =
    w.tick < s.avoidUntil
      ? connectedTo(surface(w), def.movement, [p], busy)
      : (at: Point) => staticAccess(p, at)
  const fields = w.globals.economy!.deposits
  let winner = Infinity,
    score = Infinity
  function consider(k: number) {
    const field = fields[k]
    if (!field || reserved.has(k) || busy.has(k)) return
    if (w.tick < s.avoidUntil && s.avoid === k) return
    const value =
      distanceSquared(p, field) / (CELL * CELL) +
      (field.kind === 'gem' ? 0 : 12) -
      Math.min(6, field.amount)
    // Numeric keys were visited in ascending order in a full scan.
    if (value > score || (value === score && k >= winner)) return
    if (home && distanceSquared(position(home), field) > (14 * CELL) ** 2) return
    if (!connected(field)) return
    score = value
    winner = k
  }
  // A gem can improve its distance score by at most six. Search near
  // the miner first, including ties. Check the nearest patches
  // for distant, exhausted or disconnected fields.
  const priority = home && service(home).oreTarget
  if (priority) {
    consider(pointKey(w, priority))
    if (winner !== Infinity) return { ...priority }
  }
  consider(pointKey(w, p))
  let r = 0
  while (r < 12 && (r + 1) ** 2 - 6 <= score) {
    r++
    for (const at of ring(p, 1, 1, r)) if (inside(map, at)) consider(pointKey(w, at))
  }
  if ((r + 1) ** 2 - 6 <= score) search.visit(p, () => score + 6, consider)
  const best = fields[winner]
  return best ? { x: best.x, y: best.y } : null
}

function dock(w: GameWorld, e: Actor, m: Extract<Mission, { kind: 'gather' }>) {
  const s = service(e),
    p = position(e),
    def = w.rules.units[e.type]!
  const slave = tagged(w.rules, e.type, 'worker')
  const connected = reachable(surface(w), def.movement),
    chrono = tagged(w.rules, e.type, 'chrono')
  // A single minimum preserves entity order on tied distances, including
  // when the nearest factory has no accessible unloading cell.
  let depot: Actor | undefined,
    distance = Infinity
  for (const b of w.entities()) {
    const requested = b.id === m.depot && allied(w.rules, e.owner, b.owner)
    if ((!requested && b.owner !== e.owner) || !building(spec(w, b))) continue
    if (slave ? b.id !== s.factory : !tagged(w.rules, b.type, 'refinery') || !!spec(w, b).worker) continue
    const d = distanceSquared(p, nearActor(w, p, b))
    if (!requested && d >= distance) continue
    if (
      !chrono &&
      ![...ring(position(b), spec(w, b).width, spec(w, b).height)].some((at) => connected(p, at))
    )
      continue
    depot = b
    if (requested) break
    distance = d
  }
  if (depot?.id !== m.depot) delete m.depot
  if (!depot) {
    m.target = null
    stop(e)
    s.workAt = w.tick + 30
    return
  }
  const offset = spec(w, depot).unload
  const bay = offset ? { x: position(depot).x + offset.x, y: position(depot).y + offset.y } : undefined
  // Prefer the physical unloading platform. Custom maps sometimes wall
  // off the ramp; keep the exterior fallback after a failed route.
  const useBay =
    bay && s.blocked < 3 && terrainSpeed(surface(w), def.movement, bay) && (chrono || connected(p, bay))
  if (useBay ? same(p, bay!) : distanceSquared(p, nearActor(w, p, depot)) <= 2 * CELL * CELL) {
    if (!m.target || !same(m.target, p) || e.parts.order.kind !== 'idle') {
      stop(e)
      m.target = { ...p }
      s.workAt = w.tick + w.rules.strategy!.unloadDelay
      return
    }
    // An explicit delivery to an allied refinery supports its owner.
    const h = house(w, depot.owner)
    const multiplier = gridFor(w, depot.owner).providers.has('purifier')
      ? 100 + w.rules.strategy!.purifierBonus
      : 100
    const batch = w.rules.strategy!.depositUnitsPerLoad ?? 1
    const fraction = (s.creditRemainder ?? 0) + (h.oreRemainder ?? 0)
    const value = s.cargoValue + Math.floor(fraction / batch)
    if (fraction % batch) h.oreRemainder = fraction % batch
    else delete h.oreRemainder
    delete s.creditRemainder
    let amount = Math.floor((value * multiplier) / 100)
    const link = service(depot).siphon,
      disc = link && link.until > w.tick ? w.get(link.source) : undefined
    if (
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
    w.emit('harvest:delivered', { owner: depot.owner, entity: e.id, amount, ...p })
    s.blocked = 0
    s.cargo = 0
    delete s.partialLoad
    s.cargoValue = 0
    s.workAt = w.tick + 2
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
    (useBay
      ? same(m.target, bay!)
      : distanceSquared(m.target, nearActor(w, m.target, depot)) <= 2 * CELL * CELL)
  )
    return
  if (useBay && bay) {
    if (chrono) {
      if (occupiedCells(w, depot.id).has(pointKey(w, bay))) {
        // Do not let one stationary harvester permanently starve every
        // chrono miner. After three waits use a free exterior unload cell.
        s.blocked++
        s.workAt = w.tick + 5
        return
      }
      s.blocked = 0
      m.target = bay
      stop(e)
      shedParasite(w, e)
      e.parts.position = bay
      w.emit('unit:teleport', { owner: e.owner, entity: e.id, fromX: p.x, fromY: p.y, ...bay })
      s.workAt = w.tick + w.rules.strategy!.unloadDelay
    } else {
      m.target = bay
      navigate(e, bay)
    }
    return
  }
  const busy = occupiedCells(w, e.id)
  const entries = [...ring(position(depot), spec(w, depot).width, spec(w, depot).height)]
    .filter(
      (at) =>
        terrainSpeed(surface(w), def.movement, at) &&
        !busy.has(pointKey(w, at)) &&
        (chrono || connected(p, at)),
    )
    .sort((a, b) => distanceSquared(a, p) - distanceSquared(b, p))
  const paths = s.blocked >= 3 && !chrono ? connectedTo(surface(w), def.movement, [p], busy) : null
  const destination = paths ? entries.find(paths) : entries[0]
  if (!destination) {
    s.workAt = w.tick + 10
    return
  }
  m.target = destination
  if (chrono) {
    stop(e)
    shedParasite(w, e)
    e.parts.position = destination
    w.emit('unit:teleport', {
      owner: e.owner,
      entity: e.id,
      unit: e.type,
      fromX: p.x,
      fromY: p.y,
      ...destination,
    })
    s.workAt = w.tick + w.rules.strategy!.unloadDelay
  } else navigate(e, destination)
}

function harvest(
  w: GameWorld,
  e: Actor,
  m: Extract<Mission, { kind: 'gather' }>,
  reserved: Set<number>,
  search: DepositSearch,
) {
  const p = position(e),
    s = service(e),
    d = spec(w, e),
    rules = w.rules.strategy!
  if (s.workAt > w.tick) return
  if (d.worker && building(d)) return
  if (m.returning) {
    dock(w, e, m)
    return
  }
  const fields = w.globals.economy!.deposits
  if (m.target && (!fields[pointKey(w, m.target)] || s.blocked >= 3)) {
    if (s.blocked >= 3) {
      s.avoid = pointKey(w, m.target)
      s.avoidUntil = w.tick + 150
    }
    m.target = null
    s.blocked = 0
    stop(e)
  }
  if (!m.target) m.target = selectDeposit(w, e, reserved, search)
  if (!m.target) {
    if (s.cargo) {
      m.returning = true
      dock(w, e, m)
    } else s.workAt = w.tick + 30
    return
  }
  const key = pointKey(w, m.target)
  reserved.add(key)
  if (d.worker && d.deploy) {
    if (s.cooldown > w.tick) return
    s.oreTarget = m.target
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
  if (!same(p, m.target)) {
    navigate(e, m.target)
    return
  }
  const field = fields[key]!
  // The hold is measured in loads. Share an incomplete load between
  // adjacent deposits and carry fractional credits across deliveries.
  const batch = rules.depositUnitsPerLoad ?? 1
  const partial = s.partialLoad ?? 0
  const taken = Math.min(batch - partial, field.amount)
  const value =
    taken * (field.kind === 'gem' ? rules.gemValue : rules.oreValue) + (s.creditRemainder ?? 0)
  if (!partial) s.cargo++
  if (taken + partial < batch) s.partialLoad = taken + partial
  else delete s.partialLoad
  s.cargoValue += Math.floor(value / batch)
  if (value % batch) s.creditRemainder = value % batch
  else delete s.creditRemainder
  const delay = d.harvestRate ? Math.ceil(d.harvestRate / Math.max(1, d.storage)) : rules.loadDelay
  s.workAt = w.tick + Math.ceil((delay * taken) / batch)
  field.amount -= taken
  if (!field.amount) {
    delete fields[key]
    m.target = null
  }
  if (!s.partialLoad && s.cargo >= Math.max(1, d.storage)) {
    m.returning = true
    m.target = null
  }
}

function workforce(w: GameWorld, e: Actor) {
  const d = spec(w, e),
    s = service(e)
  if (!building(d) || !d.worker || !d.workers || s.cooldown > w.tick || (s.buildUntil ?? 0) > w.tick)
    return
  const workers = [...w.entities()].filter((u) => u.type === d.worker && service(u).factory === e.id)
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
    const target =
      s.oreTarget ??
      Object.values(fields).reduce<Point | undefined>(
        (a, f) => (!a || distanceSquared(f, home) < distanceSquared(a, home) ? { x: f.x, y: f.y } : a),
        undefined,
      )
    if (target && distanceSquared(target, nearActor(w, target, e)) > (8 * CELL) ** 2) {
      s.oreTarget = target
      if (!transform(w, e, d.deploy, undefined, target)) return
    }
    s.workAt = w.tick + 60
  }
  while (s.crewCount + pending.length < d.workers) {
    const at = findExit(w, position(e), d.worker, d, 3)
    if (!at) break
    const worker = emitUnit(w, e.owner, d.worker, at)
    service(worker).factory = e.id
    startMining(worker)
    s.crewCount++
  }
}

export function economy(w: GameWorld) {
  fieldGrowth(w)
  const search = DepositSearch.forPhase(w)
  const reserved = new Set<number>()
  for (const e of w.entities()) {
    const m = service(e).mission
    if (m?.kind === 'gather' && !m.returning && m.target) reserved.add(pointKey(w, m.target))
  }
  for (const e of w.entities()) {
    if (!e.owner || service(e).lift) continue
    const s = service(e),
      m = s.mission
    if (spec(w, e).worker) workforce(w, e)
    if (!w.get(e.id)) continue
    if (tagged(w.rules, e.type, 'worker') && s.factory) {
      const master = w.get(s.factory)
      if (!master || master.owner !== e.owner) {
        s.mission = null
        s.factory = 0
        e.owner = e.parts.control.originalOwner = 0
        stop(e)
        continue
      }
    }
    if (!s.yielding && m?.kind === 'gather') harvest(w, e, m, reserved, search)
  }
}

export function approach(w: GameWorld, e: Actor, target: Actor) {
  const s = service(e),
    order = e.parts.order
  if (
    s.blocked < 3 &&
    order.kind === 'move' &&
    distanceSquared(order.destination, nearActor(w, order.destination, target)) <= 2 * CELL * CELL
  )
    return
  const d = spec(w, target),
    busy = occupiedCells(w, e.id, w.rules.units[e.type]!.movement === 'air'),
    p = position(e)
  const cells = [...ring(position(target), d.width, d.height)].filter(
    (c) => terrainSpeed(surface(w), w.rules.units[e.type]!.movement, c) && !busy.has(pointKey(w, c)),
  )
  cells.sort((a, b) => distanceSquared(a, p) - distanceSquared(b, p))
  const valid =
    s.blocked >= 3 ? connectedTo(surface(w), w.rules.units[e.type]!.movement, [p], busy) : undefined
  const next = valid ? cells.find(valid) : cells[0]
  if (next) navigate(e, next)
  else if (s.blocked >= 3) s.blocked++
  else if (spec(w, e).group === 'aircraft') navigate(e, center(w.rules, target))
}
