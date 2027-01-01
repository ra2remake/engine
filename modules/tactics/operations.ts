import { admitCrew, infantryPost } from './garrison.js'
import { updateFront } from './front.js'
import { boardBunker } from './bunker.js'
import { entryDuration } from './walking.js'
import { updateHangar } from './carrier.js'
import { missilePosition } from './trajectory.js'
import { siteChanged } from './site-event.js'
import { transferBuilding } from './ownership.js'
import { assignedExperience, copyExperience, trained } from './veterancy.js'
import { careProvider } from './strategy.js'
import { disguise } from './disguise.js'
import { onRamp, leaveDepot } from './factory.js'
import { changeDeployment } from './flight.js'
import { unloadPassenger } from './transport.js'
import { allocatePads, freePad, pads } from './airfields.js'
import { crushable } from './occupation.js'
import { repairBay } from './foundation.js'
import { canDisguiseAs, entryAction, passengerWeapon } from './interaction.js'
import { supplies } from './environment.js'
import { nearbyBridge, restoreDeck } from './bridges.js'
import { statuses } from './effects.js'
import type { Command } from '../../packages/contracts/protocol.js'
import type { System } from '../../packages/simulation/world.js'
import type { GameWorld, Actor, Tactics } from './model.js'
import { facing, stop, same, position, terrainSpeed, CELL, DIAGONAL, distanceSquared } from './model.js'
import {
  surface,
  arrived,
  building,
  center,
  incomeInterval,
  facilities,
  powerGrids,
  house,
  saleRefund,
  gridFor,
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
import { acquire, canSee, rank, type TargetingPolicy } from './targeting.js'
import { approach, economy, navigate, ApproachTraffic } from './harvest.js'
import { chargeKey, launch, resetCharge, specials } from './specials.js'

export function action(w: GameWorld, e: Actor, b: Actor) {
  if (service(b).sale) return null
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
      ammo: s.ammo,
      used: s.passengers.reduce((sum, p) => sum + w.rules.strategy!.products[p.type]!.size, 0),
    }
  }
  const kind = entryAction(w.rules, describe(e), describe(b))
  return kind === 'bridge' && nearbyBridge(w, b) === undefined ? null : kind
}
function copyUniform(w: GameWorld, e: Actor, b: Actor) {
  // Snapshot (0x522700) copies the visible type and house together.
  const visible = disguise(w.rules, b, w.tick)
  service(e).disguise = visible && visible !== 'tree' ? { ...visible } : { owner: b.owner, type: b.type }
}

function orderKit(w: GameWorld, e: Actor, b: Actor) {
  const s = service(e)
  if (s.mission?.kind === 'kit' && s.mission.target === b.id) return
  stop(e)
  s.blocked = 0
  s.mission = { kind: 'kit', target: b.id }
  // A ready Snapshot fits in the issuing tick. Preserve the usual
  // follow-up infiltration order in the same batch of player commands.
  if (tagged(w.rules, e.type, 'disguise')) useKit(w, e, b, true)
}

// Both warheads bypass damage (0x4699ca, 0x469a03). A second order
// can wait for reload, but cannot turn a vanished bomb into a capture,
// a repair or a boarding order while approaching the target.
function useKit(w: GameWorld, e: Actor, b: Actor, immediate = false) {
  const s = service(e),
    m = s.mission
  if (m?.kind !== 'kit') return
  const field = spec(w, e).kit!,
    cfg = w.rules.strategy!,
    gun = w.rules.weapons[field]!
  const snapshot = cfg.weapons[field]!.effect === 'disguise'
  if (snapshot ? !canDisguiseAs(w.rules, e, b) : action(w, e, b) !== 'defuse') {
    stop(e)
    s.mission = null
    return
  }
  if (s.disabledUntil > w.tick || s.frozenUntil > w.tick || (s.droppingUntil && s.droppingUntil > w.tick))
    return
  const from = position(e),
    to = nearActor(w, from, b)
  // MakeupKit's Range=-2 has no distance limit. It still needs live
  // house vision, checked on the order and on every subsequent tick.
  if ((!snapshot || gun.range) && distanceSquared(from, to) > gun.range ** 2) {
    delete m.fireAt
    approach(w, e, b)
    return
  }
  if (e.parts.order.kind !== 'idle') stop(e)
  if (e.parts.weapon.readyAt > w.tick) return
  s.facing = facing(from, to)
  m.fireAt ??= w.tick + (immediate ? 0 : w.rules.units[e.type]!.windup)
  if (m.fireAt > w.tick) return
  s.mission = null
  e.parts.weapon.readyAt = w.tick + gun.rof
  const shot = {
    entity: e.id,
    owner: e.owner,
    unit: e.type,
    weapon: field,
    ...from,
    aimX: to.x,
    aimY: to.y,
    target: b.id,
    due: w.tick,
  }
  if (snapshot) {
    copyUniform(w, e, b)
    w.emit('weapon:fired', shot, [e.owner])
  } else {
    service(b).bomb = null
    effect(w, 'weapon:fired', shot)
  }
}
// Mission 7 has a single door for each absorber or transport. Keep the reservation on
// the visitor so stopping, dying or changing destination frees the door.
function firstVisitor(w: GameWorld, b: Actor, ignore?: number) {
  let ready: Actor | undefined,
    score = Infinity
  for (const v of w.entities()) {
    if (v.id === ignore) continue
    const other = v.parts.service?.mission
    if (other?.kind !== 'enter' || other.target !== b.id) continue
    if (!other.waitingFor) return v.id
    // A visitor already queued beside the door needn't wait for a
    // distant squad member still manoeuvring around the foundation.
    const at = v.parts.motor.next ?? position(v)
    const dist = distanceSquared(at, nearActor(w, at, b))
    const value = dist + (v.parts.motor.next ? CELL * CELL : 0)
    if (value < score) {
      ready = v
      score = value
    }
  }
  const next = ready?.parts.service?.mission
  if (ready && next?.kind === 'enter') {
    delete next.waitingFor
    return ready.id
  }
  return undefined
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
    if (!b || !canDisguiseAs(w.rules, e, b) || !canSee(w, e.owner, b)) return 'INVALID_DISGUISE'
    if (d.kit) orderKit(w, e, b)
    else copyUniform(w, e, b)
    return null
  }
  if (c.type === 'order:enter') {
    const target = c.payload.target,
      b = typeof target === 'number' ? w.get(target) : undefined
    if (!b || !canSee(w, e.owner, b)) return 'CANNOT_ENTER'
    const kind = action(w, e, b)
    if (!kind) return 'CANNOT_ENTER'
    if (kind === 'defuse' && d.kit) {
      orderKit(w, e, b)
      return null
    }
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
    if (s.deployed && w.rules.strategy!.timing) changeDeployment(s, d, w.tick, true)
    s.deployed = false
    s.blocked = 0
    s.workAt = w.tick
    s.mission = { kind: 'enter', target: b.id }
    if (
      w.rules.strategy!.timing &&
      (kind === 'grind' ||
        (kind === 'load' &&
          (tagged(w.rules, b.type, 'bio') ||
            tagged(w.rules, b.type, 'unit-absorb') ||
            tagged(w.rules, b.type, 'transport'))))
    ) {
      const prior = firstVisitor(w, b, e.id)
      if (prior) s.mission.waitingFor = prior
    }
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
    if (!d.worker) delete s.oreTarget
    startMining(e, at)
  }
  return null
}
function infiltrate(w: GameWorld, e: Actor, b: Actor) {
  const target = house(w, b.owner),
    h = house(w, e.owner),
    d = spec(w, b)
  // BuildingClass dispatches one branch (0x45723C..0x457590). Radar
  // sites and labs may also provide a superweapon. Its timer survives.
  const policy = w.rules.strategy!
  let unlock = ''
  if (tagged(w.rules, b.type, 'radar')) {
    target.shroudedAt = w.tick + 1
    target.revealUntil = 0
  } else if (d.power > 0) {
    target.blackout = w.tick + policy.spyBlackout
  } else if (d.provides.includes('tech')) {
    const side = d.planningSide === undefined ? d.faction : ['allies', 'soviet', 'yuri'][d.planningSide]
    if (side && policy.sides[side]) unlock = 'stolen-' + side
  } else if (d.abilityKey || (d.special && tagged(w.rules, b.type, 'superweapon'))) {
    resetCharge(w, b)
  } else if (d.storage > 0 || (!policy.timing && tagged(w.rules, b.type, 'refinery'))) {
    const amount = Math.floor((target.credits * policy.spySteal) / 100)
    h.credits += amount
    target.credits -= amount
  } else if (d.producers.includes('vehicle')) unlock = 'veteran-vehicle'
  else if (d.producers.includes('infantry')) unlock = 'veteran-infantry'
  if (unlock && !h.spyTech.includes(unlock)) h.spyTech.push(unlock)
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
      w.emit('building:repaired', { entity: b.id, owner: e.owner, unit: b.type, ...position(b) })
      break
    case 'spy':
      infiltrate(w, e, b)
      siteChanged(w, b, 'spy')
      break
    case 'grind':
      w.emit('unit:recycled', { owner: e.owner, unit: e.type, ...position(b) })
      house(w, b.owner).credits += w.rules.strategy!.timing
        ? saleRefund(w.rules, e, gridFor(w, e.owner))
        : (w.rules.strategy!.products[e.type]!.recycleValue ??
          Math.floor((w.rules.units[e.type]!.cost * w.rules.strategy!.refund) / 100))
      break
    case 'load':
      if (infantryPost(w.rules, b.type)) admitCrew(w, b, () => stop(b))
      if (!b.owner) {
        b.owner = e.owner
        b.parts.control.originalOwner = e.owner
      }
      if (w.rules.strategy!.timing && tagged(w.rules, b.type, 'tankbunker')) boardBunker(w, e, b)
      host.passengers.push({
        ...(w.rules.strategy!.timing && tagged(w.rules, b.type, 'open') && !building(spec(w, b))
          ? {
              gun: {
                readyAt: e.parts.weapon.readyAt,
                fireAt: null,
                lastTarget: 0,
                burst: 0,
                heat: e.parts.weapon.heat,
              },
            }
          : {}),
        ...(s.bomb ? { charge: { bomb: s.bomb, boarded: w.tick } } : {}),
        type: e.type,
        hp: e.parts.health.hp,
        xp: s.xp,

        owner: e.owner,
        ...(s.plan?.remaining[0] ? { resume: s.plan.remaining[0] } : {}),
        ...(s.disguise ? { disguise: s.disguise } : {}),
      })
      break
    // The base game's Hospital and Armory provide on-site services.
    // They do not consume the visitor or grant global regeneration.
    case 'treat': {
      const policy = w.rules.strategy!,
        max = w.rules.units[e.type]!.hp
      e.parts.health.hp = Math.min(max, e.parts.health.hp + (policy.infantryRepairStep ?? 20))
      s.healedAt = w.tick + 1
      if (e.parts.health.hp < max) {
        s.mission = { kind: 'enter', target: b.id }
        s.workAt = w.tick + (policy.infantryRepairDelay ?? 1)
        return
      }
      break
    }
    case 'train': {
      const d = spec(w, b)
      if (d.ammo && host.ammo <= 0) return
      if (d.ammo) host.ammo--
      // 0x44bb23 promotes an ordinary recruit or veteran to elite.
      const price = Math.max(1, w.rules.units[e.type]!.cost) * w.rules.strategy!.veteranRatio
      copyExperience(s, assignedExperience(200, price))
      break
    }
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
  if (kind === 'treat' || kind === 'train') return
  detach(w, e)
  w.remove(e.id)
}
function assignments(w: GameWorld, e: Actor, traffic: ApproachTraffic) {
  const s = service(e),
    m = s.mission
  if (s.yielding || !m || m.kind === 'exit' || m.kind === 'gather' || m.kind === 'advance') return
  if (m.kind === 'unload') {
    const before = s.passengers.length
    unloadPassenger(w, e)
    if (s.passengers.length !== before) traffic.invalidate()
    return
  }
  let b = w.get(m.target)
  if (
    m.kind === 'rearm' &&
    !tagged(w.rules, e.type, 'airport-bound') &&
    (!b || service(b).sale || b.owner !== e.owner || !spec(w, b).producers.includes('aircraft'))
  ) {
    b = [...w.entities()].find(
      (u) => u.owner === e.owner && !service(u).sale && spec(w, u).producers.includes('aircraft'),
    )
    if (b) m.target = b.id
  }
  if (
    !b ||
    ((m.kind === 'rearm' || m.kind === 'service') && (service(b).sale || e.owner !== b.owner)) ||
    s.blocked > 5 ||
    !canSee(w, e.owner, b)
  ) {
    stop(e)
    s.mission = null
    return
  }
  // Wait outside a time-frozen transport or building. The target and
  // available seats are checked again when the final stride can start.
  if (
    (m.kind === 'enter' || m.kind === 'service' || m.kind === 'rearm') &&
    (service(b).frozenUntil > w.tick || (m.kind === 'enter' && s.disabledUntil > w.tick))
  ) {
    if (m.kind === 'enter') {
      delete m.step
      delete m.enterAt
      if (e.parts.order.kind === 'move') stop(e)
    }
    return
  }
  if (m.kind === 'kit') return useKit(w, e, b)
  if (m.kind === 'escort') {
    // Crush only a valid hostile victim. Otherwise move beside the target,
    // protect it at weapon range, and resume following when it moves.
    const at = position(b)
    if (crushable(w, e, b) && terrainSpeed(surface(w), w.rules.units[e.type]!.movement, at))
      navigate(e, at)
    else if (!arrived(w, e, b)) approach(w, e, b, false, false, traffic)
    else if (e.parts.order.kind === 'move' && !e.parts.motor.next) stop(e)
    return
  }
  const arrival = m.kind === 'enter' ? action(w, e, b) : null
  if (arrival === 'defuse' && spec(w, e).kit) {
    orderKit(w, e, b)
    return useKit(w, e, b)
  }
  if (m.kind === 'enter' && !arrival) {
    stop(e)
    s.mission = null
    return
  }
  if (m.kind === 'enter' && m.waitingFor) {
    const prior = w.get(m.waitingFor)?.parts.service?.mission
    if (prior?.kind !== 'enter' || prior.target !== m.target || prior.waitingFor) {
      const next = firstVisitor(w, b)
      if (next && next !== e.id) m.waitingFor = next
      else delete m.waitingFor
    }
    if (m.waitingFor) {
      // Other members of the group walk around the footprint to wait.
      if (!arrived(w, e, b)) approach(w, e, b, true, true, traffic)
      return
    }
  }
  const servicing = m.kind === 'service' || arrival === 'service'
  if (m.kind === 'rearm' && tagged(w.rules, e.type, 'airport-bound')) {
    const at = pads(w, b)[s.pad!]
    if (!at) {
      stop(e)
      s.mission = null
      return
    }
    if (!same(position(e), at) || s.flight?.fighter) {
      if (s.flight?.fighter) e.parts.order = { kind: 'move', destination: at }
      else navigate(e, at)
      return
    }
    if (w.rules.strategy!.timing?.flightLevel) {
      stop(e)
      return
    }
  } else if (servicing && !spec(w, b).producers.includes('naval')) {
    const bay = repairBay(position(b), spec(w, b))
    if (!same(position(e), bay)) {
      navigate(e, bay)
      return
    }
  } else if (!arrived(w, e, b)) {
    if (m.kind === 'enter') {
      delete m.enterAt
      delete m.step
    }
    approach(w, e, b, arrival === 'load' || arrival === 'grind', false, traffic)
    return
  }
  if (m.kind === 'enter') {
    const transport = arrival === 'load' && tagged(w.rules, b.type, 'transport')
    if (transport) {
      const host = service(b)
      const jet = spec(w, b).jumpjet
      if (
        b.parts.order.kind === 'move' ||
        b.parts.motor.next ||
        host.mission?.kind === 'unload' ||
        (jet && (!host.parked || host.flight || host.takeoff))
      ) {
        // A waiting passenger cannot pull a moving helicopter out of
        // the air. Start the final walk only after physical touchdown.
        if (jet && !host.flight && !host.parked && !host.takeoff && b.parts.order.kind === 'idle')
          host.flight = { height: jet.height, speed: 0, launch: 1 }
        delete m.enterAt
        delete m.step
        if (e.parts.order.kind === 'move') stop(e)
        return
      }
    }
    if (
      w.rules.strategy!.timing &&
      (building(spec(w, b)) || transport) &&
      (spec(w, e).group === 'infantry' || (transport && spec(w, e).group === 'vehicle')) &&
      (arrival === 'load' ||
        arrival === 'grind' ||
        arrival === 'capture' ||
        arrival === 'repair' ||
        arrival === 'spy' ||
        arrival === 'sabotage' ||
        arrival === 'bridge')
    ) {
      if (m.enterAt === undefined) {
        if (e.parts.motor.next && e.parts.order.kind === 'move') {
          // Complete the current stride without following the old queue
          // destination around a second corner after the door opens.
          navigate(e, e.parts.motor.next)
          return
        }
        // Keep the visitor targetable for the last stride into a
        // building or the drive up a transport's ramp.
        stop(e)
        const to = center(w.rules, b)
        s.facing = facing(position(e), to)
        m.step = { start: w.tick, x: Math.sign(to.x - position(e).x), y: Math.sign(to.y - position(e).y) }
        const veteran = trained(w.rules, e, 'faster') ? w.rules.strategy!.veteranSpeed : 100
        const speed = (w.rules.units[e.type]!.speed * s.speedBoost * veteran) / 10000
        if (spec(w, e).group === 'vehicle') {
          if (s.hull !== undefined) s.hull = s.facing * 32
          m.enterAt = w.tick + Math.ceil((m.step.x && m.step.y ? DIAGONAL : CELL) / Math.max(1, speed))
        } else m.enterAt = w.tick + entryDuration(position(e), to, speed)
      }
      if (w.tick < m.enterAt) return
    }
    // Re-clicking after stop or switching vehicles must not bypass the
    // weapon's reload. Stay beside the patient even if it moved meanwhile.
    if (arrival === 'repair-vehicle' && e.parts.weapon.readyAt > w.tick) {
      if (e.parts.order.kind === 'move') stop(e)
      return
    }
    if (w.tick >= s.workAt) {
      traffic.invalidate()
      complete(w, e, b, arrival)
    }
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
      cost = repairCost(
        def.cost,
        def.hp,
        def.hp - e.parts.health.hp,
        gain,
        policy.unitRepairCost,
        policy.timing ? policy.unitRepairStep : undefined,
      )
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
      else approach(w, e, b, false, false, traffic)
    }
    s.workAt = w.tick + w.rules.strategy!.unitRepairDelay
  }
}
function chargeAbilities(w: GameWorld, grids: Map<number, Network>) {
  const clocks = new Map<string, Actor[]>()
  for (const e of facilities(w).abilities) {
    if (!e.owner || e.parts.missile || (service(e).buildUntil ?? 0) > w.tick) continue
    const key = e.owner + ':' + chargeKey(w, e)
    const group = clocks.get(key)
    if (group) group.push(e)
    else clocks.set(key, [e])
  }
  for (const group of clocks.values()) {
    const owner = group[0]!.owner
    const source = group.find(
      (e) =>
        service(e).disabledUntil <= w.tick &&
        service(e).frozenUntil <= w.tick &&
        (!(spec(w, e).abilityPowered ?? spec(w, e).powered) || !grids.get(owner)!.low),
    )
    const host = source ?? group[0]!
    const d = spec(w, host),
      broadcast = tagged(w.rules, host.type, 'superweapon')
    const previous = group.reduce((n, e) => Math.max(n, service(e).charge), 0)
    const current = Math.min(d.charge, previous + Number(!!source))
    if (broadcast && d.special && !group.some((e) => service(e).announced))
      w.emit('ability:charging', { owner, entity: host.id, ability: d.special, broadcast })
    if (d.special && previous < d.charge && current === d.charge)
      w.emit('ability:ready', {
        owner,
        entity: host.id,
        ability: d.special,
        ...(broadcast ? { broadcast } : {}),
      })
    for (const e of group) {
      service(e).charge = Math.min(current, spec(w, e).charge)
      if (broadcast) service(e).announced = true
    }
  }
}

function benefits(w: GameWorld, e: Actor, grid: Network | undefined, medics: boolean) {
  const s = service(e),
    d = spec(w, e)
  if (d.income && (!d.needsEngineer || s.commissioned) && w.tick >= s.paidAt) {
    if (s.paidAt) {
      const h = house(w, e.owner)
      h.credits += d.income
      h.passiveIncome += d.income
    }
    s.paidAt = w.tick + incomeInterval(w.rules, d.incomeDelay)
  }
  const policy = w.rules.strategy!
  const provider =
      grid &&
      (grid.providers.has('hospital') || grid.providers.has('workshop')) &&
      e.parts.health.hp < w.rules.units[e.type]!.hp &&
      careProvider(d, w.rules.units[e.type]!.tags),
    infantry = provider === 'hospital'
  if (
    provider &&
    grid &&
    grid.providers.has(provider) &&
    w.tick % (infantry ? policy.hospitalDelay : policy.workshopDelay) === 0
  ) {
    s.healedAt = w.tick + 1
    e.parts.health.hp = Math.min(
      w.rules.units[e.type]!.hp,
      e.parts.health.hp + grid.care[provider] * (infantry ? policy.hospitalHeal : policy.workshopHeal),
    )
  }
  if (medics && tagged(w.rules, e.type, 'medic')) {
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
export const operations = (targeting: TargetingPolicy, workerSteps: boolean): System<Tactics> => ({
  id: 'strategy:orders',
  version: String(
    12 + Number(targeting.preferAir) + 2 * Number(workerSteps) + 4 * Number(targeting.combatSight),
  ),
  after: ['strategy:plans'],
  update(w) {
    if (w.rules.map.match?.front) updateFront(w)
    const grids = powerGrids(w)
    statuses(w, grids)
    production(w, grids)
    allocatePads(w)
    economy(w, workerSteps)
    chargeAbilities(w, grids)
    const traffic = new ApproachTraffic()
    const policy = w.rules.strategy!
    const care = w.tick % policy.hospitalDelay === 0 || w.tick % policy.workshopDelay === 0
    const medics = w.tick % 15 === 0
    const actors = w.roster(),
      { profiles } = facilities(w)
    for (let i = 0; i < actors.length; i++) {
      const e = actors[i]!
      if (!w.remains(actors, e)) continue
      if (!e.owner || e.parts.missile) continue
      const s = service(e)
      if (s.lift) continue
      const wing = s.wing
      if (
        !wing &&
        s.parked &&
        e.parts.order.kind !== 'idle' &&
        tagged(w.rules, e.type, 'carrier-plane')
      ) {
        traffic.invalidate()
        s.parked = false
      }
      if (wing && w.get(wing.carrier)?.owner !== e.owner) {
        w.remove(e.id)
        continue
      }
      if (s.frozenUntil > w.tick) {
        if (s.paidAt && profiles[i]!.product.income) s.paidAt++
        continue
      }
      if (s.hangar) updateHangar(w, e)
      if (medics || care || profiles[i]!.product.income)
        benefits(w, e, care ? grids.get(e.owner) : undefined, medics)
      const aboard = s.passengers[0]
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
      if (s.mission) assignments(w, e, traffic)
    }
    supplies(w)
    specials(w)
    for (const e of w.roster()) {
      if (!e.parts.missile) continue
      const { x, y } = missilePosition(w.rules, e, w.tick)
      // The launch rail and turn can extend beyond the edge of the board.
      e.parts.position = {
        x: Math.min(w.rules.map.width - 1, Math.max(0, Math.round(x))),
        y: Math.min(w.rules.map.height - 1, Math.max(0, Math.round(y))),
      }
    }
    acquire(w, grids, targeting)
  },
})
