import { copyExperience } from './veterancy.js'
import { startsVeteran } from './strategy.js'
import { changeDeployment } from './flight.js'
import { unloadPassenger } from './transport.js'
import { survivors } from './crew.js'
import { acceptsRally, unitLane } from './foundation.js'
import { DepositSearch } from './deposits.js'
import { deliver, finishDeparture, onRamp, ProductionTraffic } from './factory.js'
import { wallLine } from './walls.js'
import { areaAbility } from './effects.js'
import type { Command } from '../../packages/contracts/protocol.js'
import { lanes, queueLimit, productionBatchLimit } from './strategy.js'
import type { House, Lane } from './strategy.js'
import type { System } from '../../packages/simulation/world.js'
import type { Actor, GameWorld, Point, Tactics } from './model.js'
import { position, inside, terrainSpeed, stop } from './model.js'
import {
  surface,
  price,
  saleRefund,
  buildingRepair,
  building,
  constructionCells,
  occupiedCells,
  level,
  pointKey,
  factoryRate,
  productionStep,
  disembark,
  emitUnit,
  network,
  productionDependency,
  findExit,
  gridFor,
  house,
  placement,
  requirements,
  service,
  spec,
  tagged,
} from './base.js'
import type { Network } from './base.js'
import { detach } from './combat.js'

export function point(w: GameWorld, c: Command): Point | null {
  const { x, y } = c.payload
  return typeof x === 'number' && typeof y === 'number' && inside(w.rules.map, { x, y }) ? { x, y } : null
}
export function owned(w: GameWorld, c: Command) {
  const id = c.payload.entity
  const unit = typeof id === 'number' ? w.get(id) : undefined
  return unit?.owner === c.playerId &&
    !unit.parts.missile &&
    !service(unit).wing &&
    !service(unit).leap &&
    !service(unit).minePackingAt &&
    !service(unit).sortie &&
    !service(unit).sale &&
    service(unit).frozenUntil <= w.tick &&
    !(service(unit).factory && tagged(w.rules, unit.type, 'worker')) &&
    !service(unit).lift &&
    !house(w, c.playerId).eliminated
    ? unit
    : undefined
}
function queue(w: GameWorld, c: Command, splitBonus = true) {
  const h = house(w, c.playerId)
  if (h.eliminated) return 'DEFEATED'
  const { type, lane, index = 0, count = 1 } = c.payload
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > productionBatchLimit)
    return 'BAD_QUEUE'
  if (c.type === 'build:queue') {
    if (typeof type !== 'string') return 'NOT_BUILDABLE'
    const grid = gridFor(w, c.playerId)
    const reason = requirements(w.rules, h, grid, type)
    if (reason) return reason
    const d = w.rules.strategy!.products[type]!
    const line = d.group as Lane
    const list = h.queues[line]
    // One command and one announcement even for a large batch. Recheck
    // against this tick's orders, not the client's last projected queue.
    let amount = Math.min(count, queueLimit(line) - list.length)
    if (amount <= 0) return 'QUEUE_FULL'
    if (d.limit)
      amount = Math.min(
        amount,
        d.limit - (grid.counts.get(type) ?? 0) - list.filter((j) => j.type === type).length,
      )
    if (line === 'aircraft') amount = Math.min(amount, grid.pads - grid.aircraft - list.length)
    const cost = price(w.rules, grid, type, splitBonus)
    w.emit('production:accepted', { owner: c.playerId, unit: type })
    for (let i = 0; i < amount; i++)
      list.push({ type, cost, paid: 0, work: 0, paused: false, stuck: false })
    return null
  }
  if (typeof lane !== 'string' || !lanes.includes(lane as Lane) || typeof index !== 'number')
    return 'BAD_QUEUE'
  const list = h.queues[lane as Lane]
  if (c.type === 'build:cancel' && type !== undefined) {
    // Resolve by type at execution time: the head may have left the
    // factory between a right-click and its delivery over the network.
    let removed = 0
    for (let i = list.length - 1; i >= 0 && removed < count; i--) {
      const job = list[i]!
      if (job.type !== type) continue
      h.credits += job.paid
      list.splice(i, 1)
      removed++
    }
    return removed ? null : 'NO_JOB'
  }
  const job = list[index]
  if (!job) return 'NO_JOB'
  if (c.type === 'build:cancel') {
    h.credits += job.paid
    list.splice(index, 1)
  } else job.paused = c.type === 'build:pause'
  if (c.type === 'build:resume') w.emit('production:accepted', { owner: c.playerId, unit: job.type })
  return null
}

function place(w: GameWorld, c: Command) {
  const h = house(w, c.playerId),
    type = c.payload.type,
    p = point(w, c)
  if (h.eliminated || typeof type !== 'string' || !Object.hasOwn(w.rules.strategy!.products, type) || !p)
    return 'BAD_BUILDING'
  const d = w.rules.strategy!.products[type]!
  if (d.group !== 'structure' && d.group !== 'defense') return 'BAD_BUILDING'
  const list = h.queues[d.group],
    job = list[0]
  if (!job || job.type !== type || job.work < d.time * 1000) return 'NOT_READY'
  if (productionDependency(w.rules, h, gridFor(w, c.playerId), type)) return 'NOT_READY'
  if (!placement(w, c.playerId, type, p)) return 'SITE_BLOCKED'
  list.shift()
  if (d.wallRange && tagged(w.rules, type, 'wall')) {
    const occupied = constructionCells(w),
      existing = new Set<number>()
    for (const e of w.entities())
      if (e.type === type && e.owner === c.playerId) existing.add(pointKey(w, position(e)))
    const additions = wallLine(
      p,
      d.wallRange,
      (q) => inside(w.rules.map, q) && existing.has(pointKey(w, q)),
      (q) =>
        inside(w.rules.map, q) &&
        !!terrainSpeed(surface(w), w.rules.units[type]!.movement, q) &&
        level(w.rules, q) === level(w.rules, p) &&
        !occupied.has(pointKey(w, q)) &&
        !w.globals.economy!.deposits[pointKey(w, q)],
    )
    for (const q of additions) emitUnit(w, c.playerId, type, q)
  }
  const site = emitUnit(w, c.playerId, type, p)
  h.built++
  // A free vehicle waits in the factory when the exit has been sealed off.
  service(site).initialized = !d.bonus
  if (d.buildup) service(site).buildUntil = w.tick + d.buildup
  w.emit('production:placed', { owner: c.playerId, unit: type, ...p })
  return null
}

export function transform(w: GameWorld, e: Actor, type: string, destination?: Point, ore?: Point) {
  const d = w.rules.strategy!.products[type]!,
    p = position(e),
    old = spec(w, e)
  let at: Point | null = null
  const mine = old.worker ? w.rules.strategy?.timing?.slaveMiner : undefined
  if (building(d)) {
    const origins: Point[] = []
    for (let j = 0; j < d.height; j++)
      for (let i = 0; i < d.width; i++) origins.push({ x: p.x - i, y: p.y - j })
    const offset = (a: Point) =>
      Math.abs(p.x - a.x - Math.floor(d.width / 2)) + Math.abs(p.y - a.y - Math.floor(d.height / 2))
    if (!mine) origins.sort((a, b) => offset(a) - offset(b))
    at = origins.find((origin) => placement(w, e.owner, type, origin, e.id, true)) ?? null
  } else {
    at = mine
      ? { x: p.x, y: p.y }
      : { x: p.x + Math.floor(old.width / 2), y: p.y + Math.floor(old.height / 2) }
    if (!terrainSpeed(surface(w), w.rules.units[type]!.movement, at))
      at = findExit(w, p, type, old, 4, e.id)
  }
  if (!at) return 'SITE_BLOCKED'
  const prev = service(e)
  const plan = prev.plan
  // In the native slave manager a change of chassis keeps the workers
  // in the field, including their unsettled cargo and replacement timers.
  const followers = mine
    ? [...w.entities()].filter(
        (worker) =>
          service(worker).factory === e.id && worker.type === old.worker && worker.owner === e.owner,
      )
    : []
  if (old.worker && building(old) && !mine) {
    let recalled = 0
    for (const worker of w.entities()) {
      if (service(worker).factory !== e.id || worker.type !== old.worker || worker.owner !== e.owner)
        continue
      recalled++
      const carried = service(worker).cargoValue
      if (carried) {
        const h = house(w, e.owner)
        h.harvested += carried
        h.credits += carried
      }
      detach(w, worker)
      w.remove(worker.id)
    }
    for (let i = recalled; i < (prev.crewCount ?? 0); i++)
      (prev.replacements ??= []).push(w.tick + old.regen)
  }
  detach(w, e)
  w.remove(e.id)
  const next = emitUnit(w, e.owner, type, at),
    s = service(next)
  next.parts.health.hp = Math.max(
    1,
    Math.floor((e.parts.health.hp * w.rules.units[type]!.hp) / w.rules.units[e.type]!.hp),
  )
  if (building(old) && old.buildup && !building(d) && !prev.minePackingAt) {
    const amount = Math.min(old.buildup, 24)
    s.packingUntil = w.tick + amount
    s.disabledUntil = Math.max(s.disabledUntil, s.packingUntil)
    w.emit('unit:packing', { unit: e.type, owner: e.owner, amount, ...p })
  }
  if (plan) s.plan = plan
  copyExperience(s, prev)
  s.cargo = prev.cargo
  s.cargoValue = prev.cargoValue
  if (prev.gemCargo) s.gemCargo = prev.gemCargo
  if (prev.partialLoad) s.partialLoad = prev.partialLoad
  if (prev.creditRemainder) s.creditRemainder = prev.creditRemainder
  s.initialized = true
  if (old.worker) {
    if (prev.replacements) s.replacements = prev.replacements
    const target = ore ?? (building(d) ? prev.oreTarget : undefined)
    if (target) {
      s.oreTarget = target
      if (!building(d)) s.mission = { kind: 'gather', target, returning: false }
    } else if (!building(d)) s.mission = null
  }
  if (destination) next.parts.order = { kind: 'move', destination }
  if (d.buildup) s.buildUntil = w.tick + d.buildup
  if (tagged(w.rules, type, 'miner') || d.worker) s.cooldown = w.tick + 30
  if (mine) {
    s.crewCount = Math.min(d.workers, prev.crewCount ?? followers.length)
    if (s.replacements && s.replacements.length > d.workers) s.replacements.length = d.workers
    for (const worker of followers) {
      const active = service(worker)
      active.factory = next.id
      if (active.mission?.kind === 'gather' && active.mission.phase === 'unloading') delete active.walk
      stop(worker)
      active.blocked = 0
      active.mission = {
        kind: 'gather',
        target: null,
        returning:
          active.mineRestUntil === undefined &&
          (!building(d) || active.cargo >= Math.max(1, spec(w, worker).storage)),
      }
      active.workAt = w.tick + mine.managerRate
    }
    if (building(d)) {
      s.buildUntil = w.tick + mine.transformDelay
      s.cooldown = s.buildUntil
      s.workAt = Math.ceil(s.buildUntil / mine.managerRate) * mine.managerRate + mine.managerRate
    } else {
      // A mine is anchored to the same map cell in both forms.
      s.facing = 5
      s.hull = 160
      s.scanAfter = w.tick + 45
      s.cooldown = s.packingUntil ?? w.tick + 3
      s.workAt = s.cooldown
    }
  }
  w.emit('unit:deployed', { entity: next.id, previous: e.id, owner: e.owner, unit: type, ...at })
  return null
}
export function packYard(w: GameWorld, e: Actor, destination?: Point) {
  const type = spec(w, e).deploy
  if (
    !type ||
    service(e).sale ||
    (!spec(w, e).worker && (!tagged(w.rules, e.type, 'yard') || w.rules.map.match!.redeploy === false)) ||
    e.parts.control.controller !== null
  )
    return 'CANNOT_DEPLOY'
  if (destination && !terrainSpeed(surface(w), w.rules.units[type]!.movement, destination))
    return 'INVALID_DESTINATION'
  return transform(w, e, type, destination)
}

function awaitingEvacuation(w: GameWorld, e: Actor) {
  return (
    e.parts.control.controller !== null &&
    tagged(w.rules, e.type, 'tankbunker') &&
    service(e).passengers.some((p) => p.owner !== e.owner)
  )
}

function releaseBonus(w: GameWorld, e: Actor, search?: DepositSearch, vacated = false) {
  const s = service(e)
  if (s.initialized) return
  const d = spec(w, e)
  if (d.bonus) {
    const exit = findExit(w, position(e), d.bonus, d, 3, 0, search) ?? (vacated ? position(e) : null)
    if (!exit) return
    emitUnit(w, e.owner, d.bonus, exit)
  }
  s.initialized = true
}
function finalizeSale(w: GameWorld, e: Actor, amount: number) {
  const owner = e.owner
  house(w, owner).credits += amount
  w.remove(e.id)
  // A sealed exit can use the newly vacated refinery foundation.
  releaseBonus(w, e, undefined, true)
  w.emit('building:sold', { unit: e.type, owner, amount, ...position(e) })
}

function unitCommand(w: GameWorld, c: Command) {
  const e = owned(w, c)
  if (!e) return 'INVALID_ACTOR'
  const d = spec(w, e),
    s = service(e)
  if (onRamp(w, e)) return 'EXIT_BLOCKED'
  if (c.type === 'order:rally') {
    const at = point(w, c)
    if (!at || !acceptsRally(d, w.rules.units[e.type]!.tags)) return 'BAD_RALLY'
    s.rally = at
    return null
  }
  if (c.type === 'order:repair') {
    if (!d.repairable || !building(d) || e.parts.health.hp >= w.rules.units[e.type]!.hp)
      return 'CANNOT_REPAIR'
    s.repairing = !s.repairing
    // Manual cancellation pauses this building until it is repaired or re-enabled.
    if (w.rules.map.match!.autoRepair && !s.repairing) s.repairSuppressed = true
    else delete s.repairSuppressed
    return null
  }
  if (c.type === 'order:unload') {
    if (!s.passengers.length) return 'EMPTY'
    if (w.rules.strategy!.timing && tagged(w.rules, e.type, 'transport') && !building(d))
      return unloadPassenger(w, e, true)
    disembark(w, e)
    return s.passengers.length ? 'EXIT_BLOCKED' : null
  }
  if (
    e.parts.control.controller !== null &&
    !(c.type === 'order:sell' && building(d) && !tagged(w.rules, e.type, 'yard'))
  )
    return 'CONTROLLED'
  if (c.type === 'order:sell') {
    if (!d.sellable) return 'CANNOT_SELL'
    // Never discard an enemy tank because the new owner sold a bunker
    // before the original crew found a legal exit.
    if (awaitingEvacuation(w, e)) return 'EXIT_BLOCKED'
    const amount = saleRefund(w.rules, e, gridFor(w, e.owner))
    releaseBonus(w, e)
    disembark(w, e, false)
    detach(w, e)
    if (d.sellDelay) {
      // Keep the foundation occupied until the reverse make sequence ends.
      // Commit a controlled structure to this owner before releasing its link.
      e.parts.control.originalOwner = e.owner
      s.sale = { start: w.tick, amount }
      s.disabledUntil = Math.max(s.disabledUntil, w.tick + d.sellDelay + 1)
      s.repairing = false
      delete s.repairSuppressed
      delete s.buildUntil
      delete s.plan
      delete s.gate
      s.mission = null
      stop(e)
    } else {
      finalizeSale(w, e, amount)
      survivors(w, e, e.owner, true, amount)
    }
    return null
  }
  // A group order specifies the desired state, including for transformations
  // whose deployed form is a new building with a different actor id.
  if (typeof c.payload.deployed === 'boolean' && d.deploy && building(d) === c.payload.deployed)
    return null
  if (tagged(w.rules, e.type, 'yard')) return packYard(w, e)
  const lane = unitLane(d)
  if (lane) {
    const h = house(w, e.owner)
    if (gridFor(w, e.owner).factories.get(lane)?.[0]?.id !== e.id)
      w.emit('production:primary', { owner: e.owner, unit: e.type, ...position(e) })
    ;(h.primary ??= {})[lane] = e.id
    return null
  }
  if (
    typeof c.payload.deployed === 'boolean' &&
    c.payload.deployed === s.deployed &&
    !d.deploy &&
    (d.alternate || tagged(w.rules, e.type, 'deployable'))
  )
    return null
  if (s.cooldown > w.tick && d.alternate) return 'NOT_READY'
  if (areaAbility(w, e)) return null
  if (d.deploy) return transform(w, e, d.deploy)
  if (!d.alternate && !tagged(w.rules, e.type, 'deployable')) return 'CANNOT_DEPLOY'
  if (!s.deployed && tagged(w.rules, e.type, 'deploy-to-land')) {
    const at = position(e)
    if (
      s.takeoff ||
      !terrainSpeed(surface(w), 'track', at) ||
      occupiedCells(w, e.id).has(pointKey(w, at))
    )
      return 'SITE_BLOCKED'
    delete s.halt
    e.parts.weapon.readyAt = Math.max(e.parts.weapon.readyAt, w.tick + (d.deployFireDelay ?? 0))
  }
  stop(e)
  s.mission = null
  if (d.deployment && w.rules.strategy!.timing) changeDeployment(s, d, w.tick, s.deployed)
  s.deployed = !s.deployed
  return null
}
// Archived matches charged the full structural price even for a free vehicle.
export function legacyQueue(w: GameWorld, c: Command) {
  return queue(w, c, false)
}

export const productionCommands = {
  'build:queue': queue,
  'build:cancel': queue,
  'build:pause': queue,
  'build:resume': queue,
  'build:place': place,
  'order:deploy': unitCommand,
  'order:sell': unitCommand,
  'order:repair': unitCommand,
  'order:rally': unitCommand,
  'order:unload': unitCommand,
}

export function productionRate(w: GameWorld, grid: Network, count: number) {
  return factoryRate(w.rules, grid, count)
}
// A temporary shutdown pauses production. A missing prerequisite
// cancels every affected job, including those behind a paused first job.
function reconcile(w: GameWorld, id: number, h: House, grid: Network) {
  let permanent: Network | undefined
  for (const lane of lanes) {
    const preferred = h.primary?.[lane]
    if (preferred) {
      const factory = w.get(preferred)
      if (!factory || factory.owner !== id || unitLane(spec(w, factory)) !== lane) delete h.primary![lane]
    }
    const list = h.queues[lane]
    const before = list.length
    let amount = 0
    // A single order may add a hundred identical jobs. Prerequisites
    // depend on the product and this grid, never on an individual job.
    for (let end = list.length; end > 0; ) {
      const stop = end
      const type = list[--end]!.type
      while (end > 0 && list[end - 1]!.type === type) end--
      if (!productionDependency(w.rules, h, grid, type)) continue
      if (grid.disabledBuildings) {
        permanent ??= network(w.rules, w.entities(), h, id, Number.MAX_SAFE_INTEGER)
        if (!productionDependency(w.rules, h, permanent, type)) continue
      }
      for (let i = stop - 1; i >= end; i--) amount += list[i]!.paid
      list.splice(end, stop - end)
    }
    if (before !== list.length) {
      h.credits += amount
      w.emit('production:lost', { owner: id, lane, amount })
    }
  }
}

// Capture, mind control and combat can remove prerequisites after the
// production phase. Settle those houses without advancing work twice.
import { refreshSensors } from './detection.js'
export const productionSettlement: System<Tactics> = {
  id: 'strategy:settlement',
  version: '1',
  after: ['objectives:events'],
  update(w) {
    refreshSensors(w)
    let affected: Set<number> | undefined
    for (const { type, data } of w.events) {
      if (type === 'unit:destroyed') {
        if (
          typeof data.owner === 'number' &&
          data.owner &&
          typeof data.unit === 'string' &&
          building(w.rules.strategy!.products[data.unit]!)
        )
          (affected ??= new Set()).add(data.owner)
      } else if (type === 'building:captured') {
        if (typeof data.previous === 'number' && data.previous)
          (affected ??= new Set()).add(data.previous)
      } else if (type === 'control:acquired' || type === 'control:released') {
        const e = typeof data.entity === 'number' && w.get(data.entity)
        // A released building can already have been destroyed.
        if (!e || building(spec(w, e))) affected = new Set(w.state.players)
      }
    }
    if (!affected) return
    for (const id of affected) {
      const h = house(w, id)
      if (!h.eliminated && (h.primary || lanes.some((l) => h.queues[l].length)))
        reconcile(w, id, h, gridFor(w, id))
    }
  },
}

function produce(
  w: GameWorld,
  id: number,
  h: House,
  lane: Lane,
  grid: Network,
  traffic: ProductionTraffic,
) {
  const list = h.queues[lane]
  const job = list[0]
  if (!job) return
  const d = w.rules.strategy!.products[job.type]!,
    def = w.rules.units[job.type]!
  // Unlocking still requires the correct technology. All factories on
  // this lane share the work and the designated primary door.
  const factories = grid.factories.get(lane)
  if (!factories?.length || productionDependency(w.rules, h, grid, job.type)) {
    job.stuck = true
    job.offline = true
    return
  }
  if (job.offline) {
    job.stuck = false
    delete job.offline
  }
  const full = d.time * 1000
  if (job.paused) return
  if (job.work < full) {
    const { ticks, work: next, paid } = productionStep(w.rules, grid, job, factories.length)
    if (d.factoryTiming) {
      const elapsed = (job.stageTicks ?? 0) + 1
      if (elapsed < ticks) {
        job.stageTicks = elapsed
        return
      }
      // An unaffordable stage is retried on the next timer expiration.
      delete job.stageTicks
    }
    job.stuck = paid - job.paid > h.credits
    if (job.stuck) return
    h.credits -= paid - job.paid
    job.work = next
    job.paid = paid
    if (next < full) return
    w.emit('production:ready', { owner: id, unit: job.type, lane })
  }
  if (building(d)) return
  if (lane === 'aircraft' && grid.aircraft >= grid.pads) {
    job.stuck = true
    return
  }
  if (job.stuck && w.tick % 8) return
  for (const factory of factories) {
    const e = deliver(w, factory, job.type, traffic)
    if (e === 'clearing') break
    if (!e) continue
    w.emit('production:delivered', { owner: id, unit: job.type, factory: factory.type, ...position(e) })
    if (startsVeteran(h, d)) service(e).xp = def.cost * w.rules.strategy!.veteranRatio
    if (lane === 'infantry' && grid.providers.has('cloner')) {
      for (const clone of w.entities()) {
        if (
          clone.owner !== id ||
          !tagged(w.rules, clone.type, 'cloner') ||
          service(clone).disabledUntil > w.tick ||
          service(clone).frozenUntil > w.tick ||
          !!service(clone).sale ||
          (service(clone).buildUntil ?? 0) > w.tick
        )
          continue
        const copy = deliver(w, clone, job.type, traffic)
        if (copy && copy !== 'clearing') {
          copyExperience(service(copy), service(e))
          h.built++
        }
      }
    }
    list.shift()
    h.built++
    return
  }
  job.stuck = true
}

export function production(w: GameWorld, grids: Map<number, Network>) {
  let deposits: DepositSearch | undefined
  const traffic = new ProductionTraffic()
  for (const [id, grid] of grids) {
    const h = house(w, id)
    if (h.eliminated) continue
    reconcile(w, id, h, grid)
    for (const lane of lanes) produce(w, id, h, lane, grid, traffic)
  }
  const rules = w.rules.strategy!
  const actors = w.roster()
  for (const e of actors) {
    if (!w.remains(actors, e)) continue
    if (!e.owner) continue
    const s = service(e)
    if (s.sale) {
      const elapsed = w.tick - s.sale.start
      if (elapsed === 2) survivors(w, e, e.owner, true, s.sale.amount)
      if (elapsed >= spec(w, e).sellDelay!) finalizeSale(w, e, s.sale.amount)
      continue
    }
    if (w.tick % 15 === 0 && awaitingEvacuation(w, e)) disembark(w, e)
    if (s.packingUntil && s.packingUntil <= w.tick) delete s.packingUntil
    if (s.gate && s.gate.end <= w.tick) delete s.gate
    if (s.takeoff) {
      s.parked = w.tick < s.takeoff.climb
      if (s.takeoff.end <= w.tick) delete s.takeoff
    }
    if (s.mission?.kind === 'exit') finishDeparture(w, e)
    if (s.buildUntil !== undefined) {
      if (w.tick < s.buildUntil) continue
      delete s.buildUntil
    }
    if (s.initialized && !s.repairing && !w.rules.map.match!.autoRepair) continue
    const d = spec(w, e)
    if (!s.initialized) {
      if (d.bonus) deposits ??= DepositSearch.forPhase(w)
      releaseBonus(w, e, deposits)
    }
    const automatic = w.rules.map.match!.autoRepair && d.repairable && building(d)
    if (!s.repairing && !automatic) continue
    const unit = w.rules.units[e.type]!,
      hp = e.parts.health
    if (hp.hp === unit.hp) {
      s.repairing = false
      delete s.repairSuppressed
      continue
    }
    if (s.repairSuppressed) continue
    s.repairing = true
    if (w.tick % rules.repairDelay) continue
    const { healed, cost } = buildingRepair(w.rules, e.type, hp.hp)
    const h = house(w, e.owner)
    if (h.credits < cost) continue
    h.credits -= cost
    hp.hp += healed
    if (hp.hp === unit.hp) s.repairing = false
  }
}
