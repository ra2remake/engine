import { updateHangar } from './carrier.js'
import { missilePosition } from './trajectory.js'
import { siteChanged } from './site-event.js'
import { transferBuilding } from './ownership.js'
import { careProvider } from './strategy.js'
import { disguise } from './disguise.js'
import { onRamp, leaveDepot } from './factory.js'
import { allocatePads, freePad, pads } from './airfields.js'
import { crushable } from './occupation.js'
import { repairBay } from './foundation.js'
import { entryAction, passengerWeapon } from './interaction.js'
import { supplies } from './environment.js'
import { nearbyBridge, restoreDeck } from './bridges.js'
import { statuses } from './effects.js'
import type { Command } from '../../packages/contracts/protocol.js'
import type { System } from '../../packages/simulation/world.js'
import type { GameWorld, Actor, Tactics } from './model.js'
import { allied, facing, stop, same, position, terrainSpeed, CELL, distanceSquared } from './model.js'
import {
  surface,
  arrived,
  building,
  center,
  powerGrids,
  house,
  nearActor,
  pointKey,
  service,
  repairCost,
  spec,
  startMining,
  tagged,
} from './base.js'
import type { Network } from './base.js'
import { detach, effect, injure } from './combat.js'
import { owned, point, production, productionCommands } from './production.js'
import { acquire, canSee, rank } from './targeting.js'
import { approach, economy, navigate } from './harvest.js'
import { launch, specials } from './specials.js'

export function action(w: GameWorld, e: Actor, b: Actor) {
  const describe = (actor: Actor) => {
    const s = service(actor),
      control = actor.parts.control
    return {
      id: actor.id,
      type: actor.type,
      owner: actor.owner,
      hp: actor.parts.health.hp,
      controlled: control.controller !== null,
      links: control.links.length,
      lifted: !!s.lift,
      bomb: !!s.bomb,
      passengers: s.passengers.length,
      firstPassenger: s.passengers[0]?.type,
      elite: rank(w.rules, actor) === 2,
      used: s.passengers.reduce((sum, p) => sum + w.rules.strategy!.products[p.type]!.size, 0),
    }
  }
  const kind = entryAction(w.rules, describe(e), describe(b))
  return kind === 'bridge' && nearbyBridge(w, b) === undefined ? null : kind
}
function order(w: GameWorld, c: Command) {
  const e = owned(w, c)
  if (!e) return 'INVALID_ACTOR'
  if (onRamp(w, e)) return 'EXIT_BLOCKED'
  const s = service(e),
    d = spec(w, e)
  if (c.type === 'order:disguise') {
    const target = c.payload.target
    const b = typeof target === 'number' ? w.get(target) : undefined
    if (
      !tagged(w.rules, e.type, 'disguise') ||
      !b ||
      !b.owner ||
      allied(w.rules, e.owner, b.owner) ||
      spec(w, b).group !== 'infantry' ||
      !canSee(w, e.owner, b)
    )
      return 'INVALID_DISGUISE'
    const visible = disguise(w.rules, b, w.tick)
    s.disguise = visible && visible !== 'tree' ? { ...visible } : { owner: b.owner, type: b.type }
    return null
  }
  if (c.type === 'order:enter') {
    const target = c.payload.target,
      b = typeof target === 'number' ? w.get(target) : undefined
    if (!b || !canSee(w, e.owner, b)) return 'CANNOT_ENTER'
    const kind = action(w, e, b)
    if (!kind) return 'CANNOT_ENTER'
    if (kind === 'return') {
      if (s.mission?.kind === 'gather' && s.mission.returning && s.mission.depot === b.id) return null
      stop(e)
      s.blocked = 0
      s.mission = { kind: 'gather', target: null, returning: true, depot: b.id }
      s.workAt = w.tick
      return null
    }
    if (kind === 'rearm') {
      if (s.factory !== b.id || s.pad === undefined) {
        const slot = freePad(w, b, e.id)
        if (!slot) return 'NO_PAD'
        s.factory = b.id
        s.pad = slot.index
      }
      if (s.mission?.kind !== 'rearm') stop(e)
      s.mission = { kind: 'rearm', target: b.id }
      return null
    }
    if (
      (s.mission?.kind === 'enter' || (kind === 'service' && s.mission?.kind === 'service')) &&
      s.mission.target === b.id
    )
      return null
    stop(e)
    s.deployed = false
    s.blocked = 0
    s.workAt = w.tick
    s.mission = { kind: 'enter', target: b.id }
    return null
  }
  if (
    tagged(w.rules, e.type, 'worker') ||
    (!d.worker && (!tagged(w.rules, e.type, 'miner') || building(d)))
  )
    return 'NOT_MINER'
  if (c.type === 'order:return') {
    if (!s.cargo) return 'EMPTY'
    if (s.mission?.kind === 'gather' && s.mission.returning) return null
    stop(e)
    s.mission = { kind: 'gather', target: null, returning: true }
    s.workAt = 0
  } else {
    const at = point(w, c)
    if (
      (c.payload.x !== undefined || c.payload.y !== undefined) &&
      (!at || !w.globals.economy!.deposits[pointKey(w, at)])
    )
      return 'NO_RESOURCE'
    const active = s.mission
    if (
      active?.kind === 'gather' &&
      !active.returning &&
      (!at || (active.target && same(active.target, at)))
    )
      return null
    stop(e)
    if (d.worker) {
      if (at) s.oreTarget = at
      else delete s.oreTarget
      if (building(d)) {
        s.workAt = 0
        s.mission = null
        return null
      }
    }
    startMining(e, at)
  }
  return null
}
function infiltrate(w: GameWorld, e: Actor, b: Actor) {
  const target = house(w, b.owner),
    h = house(w, e.owner),
    d = spec(w, b)
  if (tagged(w.rules, b.type, 'radar')) {
    target.shroudedAt = w.tick + 1
    target.revealUntil = 0
  }
  if (d.power > 0) target.blackout = Math.max(target.blackout, w.tick + w.rules.strategy!.spyBlackout)
  if (tagged(w.rules, b.type, 'refinery')) {
    const amount = Math.floor((target.credits * w.rules.strategy!.spySteal) / 100)
    h.credits += amount
    target.credits -= amount
  }
  if (d.special && tagged(w.rules, b.type, 'superweapon')) {
    service(b).charge = 0
    delete service(b).announced
  }
  const unlocks = d.producers
    .filter((lane) => lane === 'vehicle' || lane === 'infantry')
    .map((lane) => 'veteran-' + lane)
  if (d.provides.includes('tech')) unlocks.push('stolen-' + d.faction)
  for (const token of unlocks) if (!h.spyTech.includes(token)) h.spyTech.push(token)
  effect(
    w,
    'building:infiltrated',
    { owner: b.owner, infiltrator: e.owner, entity: b.id, unit: b.type, ...position(b) },
    e.owner,
  )
}
function complete(w: GameWorld, e: Actor, b: Actor, kind: ReturnType<typeof action>) {
  const s = service(e),
    host = service(b)
  stop(e)
  s.mission = null
  switch (kind) {
    case 'defuse':
      host.bomb = null
      return
    case 'repair-vehicle': {
      const weapon = passengerWeapon(w.rules, e.type, s.passengers[0]!.type, rank(w.rules, e) === 2)
      if (!weapon) return
      const gun = w.rules.weapons[weapon]!
      e.parts.weapon.readyAt = w.tick + gun.rof
      const from = position(e),
        to = position(b)
      if (spec(w, e).turnRate) s.hull ??= s.facing * 32
      s.facing = facing(from, to)
      // A weld is observable like a weapon discharge, but must never
      // create a damaging shell or be counted as an enemy hit.
      effect(w, 'weapon:fired', {
        entity: e.id,
        owner: e.owner,
        unit: e.type,
        weapon,
        ...from,
        aimX: to.x,
        aimY: to.y,
        target: b.id,
        due: w.tick,
      })
      host.infected = null
      b.parts.health.hp = Math.min(w.rules.units[b.type]!.hp, b.parts.health.hp + gun.damage)
      if (b.parts.health.hp < w.rules.units[b.type]!.hp) s.mission = { kind: 'enter', target: b.id }
      return
    }
    case 'bridge':
      restoreDeck(w, b, e.owner)
      break
    case 'sabotage': {
      injure(w, b, Math.ceil((w.rules.units[b.type]!.hp * 2) / 5), e.id, false)
      break
    }
    case 'capture':
      transferBuilding(w, b, e.owner)
      break
    case 'repair':
      b.parts.health.hp = w.rules.units[b.type]!.hp
      break
    case 'spy':
      infiltrate(w, e, b)
      siteChanged(w, b, 'spy')
      break
    case 'grind':
      house(w, e.owner).credits +=
        w.rules.strategy!.products[e.type]!.recycleValue ??
        Math.floor((w.rules.units[e.type]!.cost * w.rules.strategy!.refund) / 100)
      break
    case 'load':
      if (!b.owner) {
        b.owner = e.owner
        b.parts.control.originalOwner = e.owner
      }
      host.passengers.push({
        ...(s.bomb ? { charge: { bomb: s.bomb, boarded: w.tick } } : {}),
        type: e.type,
        hp: e.parts.health.hp,
        xp: s.xp,
        owner: e.owner,
        ...(s.plan?.remaining[0] ? { resume: s.plan.remaining[0] } : {}),
        ...(s.disguise ? { disguise: s.disguise } : {}),
      })
      break
    case 'service':
      s.infected = null
      s.bomb = null
      s.mission = { kind, target: b.id }
      s.workAt = w.tick + w.rules.strategy!.unitRepairDelay
      return
    default:
      return
  }
  if (building(spec(w, b)))
    w.emit('building:entered', { entity: b.id, owner: e.owner, unit: e.type, ...position(b) })
  detach(w, e)
  w.remove(e.id)
}
function assignments(w: GameWorld, e: Actor) {
  const s = service(e),
    m = s.mission
  if (s.yielding || !m || m.kind === 'exit' || m.kind === 'gather' || m.kind === 'advance') return
  let b = w.get(m.target)
  if (
    m.kind === 'rearm' &&
    !tagged(w.rules, e.type, 'airport-bound') &&
    (!b || b.owner !== e.owner || !spec(w, b).producers.includes('aircraft'))
  ) {
    b = [...w.entities()].find((u) => u.owner === e.owner && spec(w, u).producers.includes('aircraft'))
    if (b) m.target = b.id
  }
  if (
    !b ||
    ((m.kind === 'rearm' || m.kind === 'service') && e.owner !== b.owner) ||
    s.blocked > 5 ||
    !canSee(w, e.owner, b)
  ) {
    stop(e)
    s.mission = null
    return
  }
  if (m.kind === 'escort') {
    // Crush only a valid hostile victim. Otherwise move beside the target,
    // protect it at weapon range, and resume following when it moves.
    const at = position(b)
    if (crushable(w, e, b) && terrainSpeed(surface(w), w.rules.units[e.type]!.movement, at))
      navigate(e, at)
    else if (!arrived(w, e, b)) approach(w, e, b)
    else if (e.parts.order.kind === 'move' && !e.parts.motor.next) stop(e)
    return
  }
  const arrival = m.kind === 'enter' ? action(w, e, b) : null
  if (m.kind === 'enter' && !arrival) {
    stop(e)
    s.mission = null
    return
  }
  const servicing = m.kind === 'service' || arrival === 'service'
  if (m.kind === 'rearm' && tagged(w.rules, e.type, 'airport-bound')) {
    const at = pads(w, b)[s.pad!]
    if (!at) {
      stop(e)
      s.mission = null
      return
    }
    if (!same(position(e), at)) {
      navigate(e, at)
      return
    }
  } else if (servicing && !spec(w, b).producers.includes('naval')) {
    const bay = repairBay(position(b), spec(w, b))
    if (!same(position(e), bay)) {
      navigate(e, bay)
      return
    }
  } else if (!arrived(w, e, b)) {
    approach(w, e, b)
    return
  }
  if (m.kind === 'enter') {
    // Re-clicking after stop or switching vehicles must not bypass the
    // weapon's reload. Stay beside the patient even if it moved meanwhile.
    if (
      arrival === 'repair-vehicle' &&
      (e.parts.weapon.readyAt > w.tick || s.disabledUntil > w.tick || s.frozenUntil > w.tick)
    ) {
      if (e.parts.order.kind === 'move') stop(e)
      return
    }
    if (w.tick >= s.workAt) complete(w, e, b, arrival)
    return
  }
  if (m.kind !== 'service' || e.parts.order.kind !== 'attack') stop(e)
  if (w.tick < s.workAt) return
  if (m.kind === 'rearm') {
    const d = spec(w, e)
    s.ammo = Math.min(d.ammo, s.ammo + 1)
    s.workAt = w.tick + d.reload
    if (s.ammo >= d.ammo) s.mission = null
  } else {
    s.infected = null
    s.bomb = null
    const def = w.rules.units[e.type]!,
      h = house(w, e.owner)
    const policy = w.rules.strategy!
    const gain = Math.min(policy.unitRepairStep, def.hp - e.parts.health.hp),
      cost = repairCost(def.cost, def.hp, def.hp - e.parts.health.hp, gain, policy.unitRepairCost)
    if (cost <= h.credits) {
      h.credits -= cost
      e.parts.health.hp += gain
    }
    if (e.parts.health.hp >= def.hp) {
      if (spec(w, b).producers.includes('naval')) {
        s.mission = null
        if (service(b).rally) navigate(e, service(b).rally!)
        return
      }
      const exit = leaveDepot(w, e, b)
      if (exit === null) return
      s.mission = null
      const rally = service(b).rally
      if (exit) {
        s.factory = b.id
        s.mission = {
          kind: 'exit',
          target: exit,
          rally: rally && terrainSpeed(surface(w), def.movement, rally) ? rally : null,
        }
        navigate(e, exit)
      } else if (rally && terrainSpeed(surface(w), def.movement, rally)) navigate(e, rally)
      else approach(w, e, b)
    }
    s.workAt = w.tick + w.rules.strategy!.unitRepairDelay
  }
}
function benefits(w: GameWorld, e: Actor, grid: Network) {
  const s = service(e),
    d = spec(w, e)
  if (d.income && w.tick >= s.paidAt) {
    if (s.paidAt) {
      const h = house(w, e.owner)
      h.credits += d.income
      h.passiveIncome += d.income
    }
    s.paidAt = w.tick + d.incomeDelay
  }
  const broadcast = !!d.special && tagged(w.rules, e.type, 'superweapon')
  if (broadcast && d.special && !s.announced && (s.buildUntil ?? 0) <= w.tick) {
    w.emit('ability:charging', { owner: e.owner, entity: e.id, ability: d.special, broadcast })
    s.announced = true
  }
  if (
    d.special &&
    d.special !== 'force' &&
    (s.buildUntil ?? 0) <= w.tick &&
    s.disabledUntil <= w.tick &&
    (!d.powered || !grid.low) &&
    s.charge < d.charge
  ) {
    if (++s.charge === d.charge)
      w.emit('ability:ready', {
        owner: e.owner,
        entity: e.id,
        ability: d.special,
        ...(broadcast ? { broadcast } : {}),
      })
  }
  const policy = w.rules.strategy!
  const provider =
      (grid.providers.has('hospital') || grid.providers.has('workshop')) &&
      careProvider(d, w.rules.units[e.type]!.tags),
    infantry = provider === 'hospital'
  if (
    provider &&
    grid.providers.has(provider) &&
    e.parts.health.hp < w.rules.units[e.type]!.hp &&
    w.tick % (infantry ? policy.hospitalDelay : policy.workshopDelay) === 0
  ) {
    s.healedAt = w.tick + 1
    e.parts.health.hp = Math.min(
      w.rules.units[e.type]!.hp,
      e.parts.health.hp + (infantry ? policy.hospitalHeal : policy.workshopHeal),
    )
  }
  if (w.tick % 15 === 0 && tagged(w.rules, e.type, 'medic')) {
    for (const u of w.entities())
      if (
        u.owner === e.owner &&
        spec(w, u).group === 'infantry' &&
        distanceSquared(center(w.rules, e), nearActor(w, position(e), u)) <= (4 * CELL) ** 2
      ) {
        u.parts.health.hp = Math.min(w.rules.units[u.type]!.hp, u.parts.health.hp + 5)
      }
  }
}
export const operationCommands = {
  ...productionCommands,
  'order:enter': order,
  'order:disguise': order,
  'order:harvest': order,
  'order:return': order,
  'order:special': launch,
}
export const operations: System<Tactics> = {
  id: 'strategy:orders',
  version: '12',
  after: ['strategy:plans'],
  update(w) {
    const grids = powerGrids(w)
    statuses(w, grids)
    production(w, grids)
    allocatePads(w)
    economy(w)
    const shields = new Map<number, Actor[]>()
    for (const e of w.entities()) {
      if (!e.owner || e.parts.missile || service(e).lift) continue
      const wing = service(e).wing
      if (wing && w.get(wing.carrier)?.owner !== e.owner) {
        w.remove(e.id)
        continue
      }
      if (service(e).hangar) updateHangar(w, e)
      if (spec(w, e).special === 'force' && (service(e).buildUntil ?? 0) <= w.tick) {
        const group = shields.get(e.owner) ?? []
        group.push(e)
        shields.set(e.owner, group)
      }
      benefits(w, e, grids.get(e.owner)!)
      const s = service(e),
        aboard = s.passengers[0]
      if (
        s.guard &&
        !s.mission &&
        aboard &&
        spec(w, e).passengerWeapons.length &&
        tagged(w.rules, aboard.type, 'engineer')
      ) {
        let range = ((w.rules.units[e.type]!.sight + 2) * CELL) ** 2
        let best: Actor | undefined
        for (const patient of w.entities()) {
          const dist = distanceSquared(position(e), position(patient))
          if (dist <= range && patient.id !== e.id && action(w, e, patient) === 'repair-vehicle') {
            range = dist
            best = patient
          }
        }
        if (best) {
          s.mission = { kind: 'enter', target: best.id }
          s.workAt = w.tick
        } else delete s.guard
      }
      if (s.mission) assignments(w, e)
    }
    // Mirror one charge per house across eligible sources so losing a lab
    // preserves progress, without letting multiple labs accelerate the clock.
    for (const [owner, group] of shields) {
      const source = group.find(
        (e) => service(e).disabledUntil <= w.tick && (!spec(w, e).powered || !grids.get(owner)!.low),
      )
      if (!source) continue
      const limit = spec(w, source).charge
      const previous = group.reduce((n, e) => Math.max(n, service(e).charge), 0)
      const current = Math.min(limit, previous + 1)
      if (current === limit && previous < limit)
        w.emit('ability:ready', { owner, entity: source.id, ability: 'force' })
      for (const e of group) service(e).charge = Math.min(current, spec(w, e).charge)
    }
    supplies(w)
    specials(w)
    for (const e of w.entities()) {
      if (!e.parts.missile) continue
      const { x, y } = missilePosition(w.rules, e, w.tick)
      e.parts.position = { x: Math.round(x), y: Math.round(y) }
    }
    acquire(w, grids)
  },
}
