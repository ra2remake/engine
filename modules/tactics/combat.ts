import { shedDebris } from './debris.js'
import { frighten } from './infantry.js'
import { missileBlast } from './trajectory.js'
import { infantryPost, postOpen } from './garrison.js'
import { uncloak } from './disguise.js'
import { wreckCrate } from './crates.js'
import { percentFloor } from './precision.js'
import { passengerWeapon } from './interaction.js'
import { movingCenter } from './travel.js'
import { direction } from './angles.js'
import { planeFall, wreckDuration } from './flight.js'
import { earnExperience, rank } from './veterancy.js'
import { airborne } from './displacement.js'
import { siteChanged } from './site-event.js'
import { sink } from './sinking.js'
import { survivors } from './crew.js'
import type { Vicinity } from './spatial.js'
import type { DeepReadonly } from '../../packages/contracts/data.js'
import type { EventFields } from '../../packages/contracts/protocol.js'
import type { System } from '../../packages/simulation/world.js'
import { sightOf } from './model.js'
import type { Actor, GameWorld, Shell, Tactics, Weapon } from './model.js'
import {
  allied,
  CELL,
  DIAGONAL,
  distanceSquared,
  interruptOrders,
  position,
  stage,
  stop,
  terrainSpeed,
} from './model.js'
import {
  surface,
  building,
  landedEmplacement,
  disembark,
  house,
  service,
  tagged,
  center,
  spec,
} from './base.js'
import { visible } from './movement.js'

export function armorDamage(power: number, ratio: number, native: boolean, maximum = 10000) {
  const damage = percentFloor(power, ratio)
  return native ? Math.min(maximum, damage) : damage
}

// TotalDamage truncates the distance-adjusted power before applying
// Verses. A single combined division changes splash damage on armour.
export function hitDamage(
  weapon: DeepReadonly<Weapon>,
  armor: string,
  distance: number,
  native = false,
  maximum = 10000,
): number {
  const ratio = weapon.verses[armor] ?? 0
  if (distance > weapon.radius || !ratio || weapon.mode !== 'damage') return 0
  if (native) {
    // Interpolate the configured edge percentage in whole leptons.
    // Only the resulting power and the armour adjustment are floored.
    const radius = Math.floor(weapon.radius / 100)
    let power = weapon.damage
    if (radius && distance && weapon.edgePercent !== 100) {
      const offset = Math.floor(distance / 100)
      power = Math.floor(
        (power * (100 * (radius - offset) + weapon.edgePercent * offset)) / (100 * radius),
      )
    }
    return armorDamage(power, ratio, true, maximum)
  }
  if (!distance) return armorDamage(weapon.damage, ratio, native)
  const scale = 100 * weapon.radius - (100 - weapon.edgePercent) * distance
  const power = Number((BigInt(weapon.damage) * BigInt(scale)) / BigInt(100 * weapon.radius))
  const damage = armorDamage(power, ratio, native)
  return damage === 0 && power && scale * 4 >= 100 * weapon.radius ? 1 : damage
}

// Capture visibility at the instant of each effect. The view at the end
// of this tick may already have lost a scout or acquired a new controller.
export function effect(
  w: GameWorld,
  type: string,
  data: EventFields & { x: number; y: number },
  extra?: number,
  area?: () => Vicinity,
) {
  const witnesses = new Set<number>()
  if (extra !== undefined) witnesses.add(extra)
  if (typeof data.owner === 'number' && data.owner) witnesses.add(data.owner)
  for (const observer of area?.().viewers(data) ?? w.entities()) {
    if (
      observer.owner &&
      !witnesses.has(observer.owner) &&
      distanceSquared(position(observer), data) <= (sightOf(w.rules, observer) * CELL) ** 2 &&
      (!area || w.get(observer.id))
    ) {
      witnesses.add(observer.owner)
      if (witnesses.size === w.state.players.length && !witnesses.has(0)) break
    }
  }
  w.emit(
    type,
    data,
    [...witnesses].sort((a, b) => a - b),
  )
}

function unlink(owner: Actor, id: number) {
  owner.parts.control.links = owner.parts.control.links.filter((target) => target !== id)
  for (const rider of owner.parts.service?.passengers ?? [])
    if (rider.gun?.captive === id) delete rider.gun.captive
}
export function release(w: GameWorld, e: Actor) {
  const c = e.parts.control
  if (c.controller === null) return
  const previous = w.get(c.controller)
  if (previous) unlink(previous, e.id)
  c.controller = null
  delete c.warped
  e.owner = c.originalOwner
  interruptOrders(e)
  effect(w, 'control:released', { entity: e.id, owner: e.owner, ...position(e) }, previous?.owner)
}
export function control(
  w: GameWorld,
  source: Actor,
  target: Actor,
  weapon: DeepReadonly<Weapon>,
  bypassImmunity = false,
  seat?: number,
) {
  const controller = source.parts.control
  if (
    (allied(w.rules, source.owner, target.owner) &&
      !(
        source.owner !== target.owner &&
        source.parts.order.kind === 'attack' &&
        source.parts.order.target === target.id &&
        source.parts.order.force
      )) ||
    target.parts.service?.sale ||
    target.parts.control.controller !== null ||
    controller.controller !== null ||
    target.parts.control.links.length ||
    (w.rules.units[target.type]!.immune && !bypassImmunity)
  )
    return
  const rider = seat === undefined ? undefined : service(source).passengers[seat]?.gun
  if (seat !== undefined && !rider) return
  if (rider) {
    const previous = rider.captive ? w.get(rider.captive) : undefined
    if (previous) release(w, previous)
    rider.captive = target.id
  } else if (!weapon.unlimited && controller.links.length >= weapon.damage) {
    const oldest = w.get(controller.links[0]!)
    if (oldest) release(w, oldest)
  }
  // The tank keeps its original allegiance when the bunker changes hands.
  if (tagged(w.rules, target.type, 'tankbunker')) disembark(w, target)
  controller.links.push(target.id)
  target.parts.control.controller = source.id
  target.parts.control.originalOwner = target.owner
  target.owner = source.owner
  interruptOrders(target)
  if (!rider) stop(source)
  effect(
    w,
    'control:acquired',
    { entity: target.id, owner: source.owner, source: source.id, ...position(target) },
    target.parts.control.originalOwner,
  )
}
// 0x70D690 chooses a configured DeathWeapon, then the current primary,
// then the CombatDamage fallback at half of the type's maximum health.
// Explodes and the airborne landing callback decide WHEN this runs.
function detonateWreck(
  w: GameWorld,
  e: Actor,
  due: number,
  landing?: { x: number; y: number },
  ground?: Shell['blast'],
) {
  const cfg = w.rules.strategy!,
    d = spec(w, e),
    unit = w.rules.units[e.type]!
  const primary = rank(w.rules, e) === 2 && d.elite ? d.elite : unit.weapons[0]
  const selected = d.deathWeapon || primary
  const name = selected || cfg.defaultDeathWeapon
  if (!name) return
  const meta = cfg.weapons[name]!
  const weapon = meta.detonation || name
  const damage = meta.detonation
    ? w.rules.weapons[weapon]!.damage
    : selected
      ? percentFloor(w.rules.weapons[weapon]!.damage, d.deathPercent)
      : Math.floor(unit.hp / 2)
  if (!damage) return
  const aim = landing ?? center(w.rules, e)
  const blast =
    ground ??
    (building(d) && (!(d.width % 2) || !(d.height % 2))
      ? { x: aim.x * 256 - (d.width % 2 ? 0 : 128), y: aim.y * 256 - (d.height % 2 ? 0 : 128), z: 0 }
      : undefined)
  w.globals.shots.push({
    ...aim,
    source: e.id,
    owner: e.owner,
    weapon,
    deathExplosion: true,
    deathDamage: damage,
    due,
    air: false,
    ...(blast ? { blast } : {}),
    ...(ground ? { planeWreck: true as const } : {}),
  })
}

function fixedWingWreck(w: GameWorld, e: Actor) {
  const status = service(e),
    f = status.flight,
    wing = status.wing?.course ?? status.sortie?.course ?? f?.fighter
  const level = spec(w, e).flightLevel ?? w.rules.strategy!.timing!.flightLevel ?? 1500
  const height = f?.height ?? level
  if (!height) return {}
  const heading = status.flightHeading ?? status.facing
  const speed = f ? Math.trunc(f.speed / 100) : Math.floor(w.rules.units[e.type]!.speed / 100)
  const bearing = wing ? direction(wing) : Math.trunc((heading * 32767) / 4)
  const p = movingCenter(w, e)
  const origin = wing ?? { x: Math.round(p.x * 256), y: Math.round(p.y * 256) }
  const step = wing?.step ?? 0,
    remaining = wing?.remaining ?? 0
  const course = planeFall(height, origin, speed, bearing, step, remaining)
  const clip = (x: number, width: number) => Math.min((width - 1) * 256, Math.max(0, x))
  const raw = { x: clip(course.x, w.rules.map.width), y: clip(course.y, w.rules.map.height), z: 0 }
  const at = { x: Math.round(raw.x / 256), y: Math.round(raw.y / 256) }
  // Every wreck descends once per tick regardless of other landings.
  const due = w.tick + course.duration
  detonateWreck(w, e, due, at, raw)
  return {
    crashX: at.x,
    crashY: at.y,
    crashDuration: due - w.tick,
    crashHeight: height,
    facing: heading,
    ...(remaining
      ? { crashSpeed: speed, crashBearing: bearing, crashStep: step, crashTurn: remaining }
      : {}),
    crashOffsetX: origin.x - position(e).x * 256,
    crashOffsetY: origin.y - position(e).y * 256,
    crashEndX: raw.x - at.x * 256,
    crashEndY: raw.y - at.y * 256,
  }
}

// Resolve a wreck independently of the removed unit. Both the client and the
// delayed ground hit use this same endpoint and tick, including at map edges.
function fallingAircraft(w: GameWorld, e: Actor) {
  const status = e.parts.service
  if (!status || status.parked) return {}
  const d = spec(w, e),
    jet = d.jumpjet
  if (w.rules.strategy!.timing && jet?.crashable && airborne(w, e)) {
    const at = position(e),
      height = status.flight?.height ?? jet.height
    if (!height) return {}
    const duration = wreckDuration(jet, height)
    // UnitClass 0x7461BF checks BalloonHover before firing on impact.
    // Infantry and ordinary helicopters tumble without this explosion.
    if (jet.balloon && d.group !== 'infantry') detonateWreck(w, e, w.tick + duration, at)
    return {
      crashX: at.x,
      crashY: at.y,
      crashDuration: duration,
      crashHeight: height,
      facing: status.facing,
    }
  }
  if (w.rules.strategy!.timing && d.fixedWing) return fixedWingWreck(w, e)
  if (!tagged(w.rules, e.type, 'airport-bound')) return {}
  const level = spec(w, e).flightLevel ?? 1500
  const duration = Math.max(8, Math.round(27 * Math.sqrt(level / 1500)))
  const unit = w.rules.units[e.type]!
  const heading = status.flightHeading ?? status.facing
  const dx = [0, 1, 1, 1, 0, -1, -1, -1][heading]!
  const dy = [-1, -1, 0, 1, 1, 1, 0, -1][heading]!
  const length = Math.max(1, Math.round((unit.speed * duration) / (dx && dy ? DIAGONAL : CELL)))
  let at = { ...position(e) }
  for (let i = 0; i < length; i++) {
    const next = { x: at.x + dx, y: at.y + dy }
    if (!terrainSpeed(w.rules, 'air', next)) break
    at = next
  }
  const queue = (w.globals.economy!.crashes ??= [])
  queue.push({ at, source: e.id, due: w.tick + duration, damage: Math.max(1, Math.ceil(unit.hp / 2)) })
  return { crashX: at.x, crashY: at.y, crashDuration: duration, facing: heading }
}

export function injure(
  w: GameWorld,
  target: Actor,
  damage: number,
  source: number,
  propagate = true,
  area?: () => Vicinity,
  weapon?: string,
  publicCause = false,
  fatal = false,
  sourceOwner?: number,
  impact?: { power?: number; cull?: boolean },
) {
  if (
    !damage ||
    (!target.owner && w.rules.strategy && tagged(w.rules, target.type, 'reusable-garrison')) ||
    (w.rules.map.match?.invincibleTech &&
      tagged(w.rules, target.type, 'tech-site') &&
      !(fatal && target.owner && house(w, target.owner).eliminated)) ||
    !w.get(target.id) ||
    (!fatal &&
      (target.parts.service?.mineRestUntil !== undefined ||
        target.parts.service?.leap ||
        (target.parts.service?.shieldUntil ?? 0) > w.tick ||
        (w.rules.strategy && tagged(w.rules, target.type, 'invulnerable'))))
  )
    return
  const erased = !!(weapon && w.rules.strategy?.weapons[weapon]?.effect === 'erase')
  if (target.parts.service?.erasers && !erased && !fatal) return
  const hp = target.parts.health
  const taken = Math.min(hp.hp, damage)
  hp.hp -= taken
  const status = target.parts.service
  if (status) {
    const aggressor = w.get(source)
    if (taken && hp.hp > 0 && !fatal && !erased) frighten(w, target, aggressor)
    if (
      aggressor &&
      (!!aggressor.owner !== !!target.owner ||
        (w.rules.behaviors?.[target.type]?.player === 'retaliate' &&
          target.owner &&
          !allied(w.rules, target.owner, aggressor.owner)))
    ) {
      status.retaliation = source
      status.scanAfter = w.tick
    }
    const attached = status.infected
    if (attached && source !== attached.source) {
      // 0x4D738E applies this before armour reduction. The timer only
      // prevents emergence, the parasite continues biting on schedule.
      const threshold = w.rules.strategy!.products[attached.type]!.suppressionThreshold ?? 0
      const incomingPower = impact?.power ?? damage
      if (incomingPower > threshold) attached.suppressedUntil = w.tick + 2 * incomingPower - threshold
    }
    if (taken) uncloak(w, target)
    status.lastHit = w.tick + 1
    if (building(spec(w, target))) {
      if (aggressor?.owner && !allied(w.rules, target.owner, aggressor.owner)) status.attacker = source
      else delete status.attacker
    }
    const delay = w.rules.strategy!.products[target.type]!.camouflageDelay
    if (delay) status.coverAt = w.tick + 1 + delay
  }
  const data = {
    entity: target.id,
    unit: target.type,
    owner: target.owner,
    source,
    ...position(target),
    ...(weapon ? { weapon } : {}),
    ...(publicCause ? { publicCause: true } : {}),
    ...(status
      ? {
          subcell: status.subcell,
          facing: status.facing,
          ...(status.flight ? { altitude: status.flight.height } : {}),
          ...(status.deployed ? { deployed: true } : {}),
          parked: status.parked || (!status.flight?.height && landedEmplacement(w.rules, target)),
          cloaked: status.cloak,
        }
      : {}),
  }
  effect(w, 'unit:damaged', { ...data, amount: taken }, undefined, area)
  if (w.rules.strategy) {
    if (propagate && damage > 1 && tagged(w.rules, target.type, 'wall')) {
      for (const other of w.entities()) {
        if (other.id === target.id || !tagged(w.rules, other.type, 'wall')) continue
        const a = position(target),
          b = position(other)
        if (Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) === 1)
          injure(
            w,
            other,
            Math.floor(damage / 2),
            source,
            false,
            area,
            weapon,
            publicCause,
            false,
            sourceOwner,
          )
      }
    }
    if (
      !erased &&
      service(target).passengers.length &&
      (tagged(w.rules, target.type, 'garrison')
        ? !postOpen(w.rules, hp.hp, w.rules.units[target.type]!.hp)
        : hp.hp <= 0 && infantryPost(w.rules, target.type))
    )
      disembark(w, target, false)
    if (hp.hp <= 0) {
      const d = spec(w, target)
      if (!erased && w.rules.strategy?.timing) wreckCrate(w, target)
      if (!erased && target.parts.missile && w.rules.strategy?.timing) {
        const blast = missileBlast(w.rules, target, w.tick)
        if (blast) {
          const { shot } = target.parts.missile
          w.globals.shots.push({ ...shot, blast, due: w.tick + 1 })
        }
      }
      const charge = service(target).bomb
      if (!erased && charge?.weapon && charge.owner !== undefined) {
        service(target).bomb = null
        w.globals.shots.push({
          ...center(w.rules, target),
          source: charge.source,
          owner: charge.owner,
          weapon: charge.weapon,
          due: w.tick,
          air: false,
        })
      }
      // Only explosive IFV modes arm its DeathWeapon. Both the terrorist
      // and Ivan trigger CRNuke, including when killed before firing.
      const timing = w.rules.strategy?.timing
      const passengers = service(target).passengers
      const mode =
        passengers.length && d.passengerWeapons.length
          ? passengerWeapon(w.rules, target.type, passengers[0]!.type)
          : undefined
      const armed = !d.passengerWeapons.length || (mode && w.rules.strategy?.weapons[mode]?.suicide)
      // Enqueue (do not recurse into) the impact. The firing pass is
      // complete by the time the chain reaches a second wreck.
      if (timing) {
        if (!erased && (d.explodes || (armed && mode))) detonateWreck(w, target, w.tick)
      } else if (
        !erased &&
        d.deathWeapon &&
        armed &&
        d.deathPercent &&
        !(source === target.id && tagged(w.rules, target.type, 'suicide'))
      ) {
        w.globals.shots.push({
          ...center(w.rules, target),
          source: target.id,
          owner: target.owner,
          weapon: d.deathWeapon,
          deathExplosion: true,
          due: w.tick + 1,
          air: false,
          multiplier: d.deathPercent,
        })
      }
      const killer = w.get(source)
      if (d.worker)
        for (const worker of w.entities()) {
          const slave = service(worker)
          if (worker.type !== d.worker || slave.factory !== target.id) continue
          // Limboed crew belong to the mine, including during reload.
          // Only workers still on the map can change sides. A carried
          // bale stays with that worker. It is never an automatic credit.
          if (slave.mineRestUntil !== undefined) {
            detach(w, worker)
            w.remove(worker.id)
            continue
          }
          if (target.owner && house(w, target.owner).eliminated && worker.owner === target.owner) continue
          interruptOrders(worker)
          worker.owner = worker.parts.control.originalOwner = killer?.owner ?? 0
          slave.factory = 0
          delete slave.mineExiting
          delete slave.walk
        }
      if (
        !erased &&
        passengers.length &&
        !(armed && mode) &&
        !building(d) &&
        !airborne(w, target) &&
        !terrainSpeed(surface(w), 'marine', position(target))
      ) {
        disembark(w, target)
      }
      // Cargo still aboard a wreck is lost. A projectile retains the
      // attacker's house even if its launcher has already been destroyed.
      const owner = sourceOwner ?? killer?.owner
      if (owner && !target.parts.missile && !allied(w.rules, owner, data.owner) && data.owner) {
        const lost = building(d)
          ? []
          : service(target).passengers.filter((p) => !allied(w.rules, owner, p.owner))
        house(w, owner).killed += 1 + lost.length
        const front = w.rules.map.match?.front
        if (
          front &&
          !front.bases.some((b) => b.owner === owner) &&
          !house(w, owner).eliminated &&
          !house(w, data.owner).eliminated
        ) {
          const h = house(w, owner)
          const percent = front.bounty + (front.bonuses[h.country]?.bounty ?? 0)
          const cost = lost.reduce(
            (sum, p) => sum + w.rules.units[p.type]!.cost,
            w.rules.units[target.type]!.cost,
          )
          const award = Math.floor((cost * percent) / 100)
          h.credits += award
          h.passiveIncome += award
        }
        if (killer?.owner === owner && w.rules.strategy.products[killer.type]!.trainable) {
          const gain = (id: string) =>
            earnExperience(w.rules, killer.type, service(killer), w.rules.units[id]!.cost)
          gain(target.type)
          for (const passenger of lost) gain(passenger.type)
        }
      }
    }
  }
  if (hp.hp > 0) return
  const crash = w.rules.strategy && !erased ? fallingAircraft(w, target) : {}
  const sinkTicks = !erased && !fatal ? sink(w, target, !!impact?.cull) : undefined
  const debrisSeed =
    !erased &&
    w.rules.strategy?.timing &&
    !sinkTicks &&
    !target.parts.missile &&
    !airborne(w, target) &&
    !terrainSpeed(surface(w), 'marine', position(target))
      ? shedDebris(w, target, movingCenter(w, target))
      : undefined
  detach(w, target)
  w.remove(target.id)
  if (!erased && status?.infected?.source !== source) survivors(w, target, data.owner, false)
  if (w.rules.strategy && building(spec(w, target))) siteChanged(w, target, 'destroy')
  effect(
    w,
    'unit:destroyed',
    {
      ...data,
      ...crash,
      ...(debrisSeed !== undefined ? { debrisSeed } : {}),
      ...(sinkTicks ? { sinkTicks } : {}),
    },
    undefined,
    area,
  )
}

export function detach(w: GameWorld, target: Actor) {
  const c = target.parts.control
  for (const id of c.links.slice()) {
    const captive = w.get(id)
    if (captive) release(w, captive)
  }
  if (c.controller !== null) {
    const owner = w.get(c.controller)
    if (owner) unlink(owner, target.id)
  }
  c.links = []
  c.controller = null
  delete c.warped
  c.overloadAt = null
}

export function overload(w: GameWorld, e: Actor) {
  const control = e.parts.control
  const count = control.links.length
  const table = w.rules.overload
  const entry = table.find((o) => count <= o.count) ?? table.at(-1)
  if (!count || !entry?.damage) {
    control.overloadAt = null
    return
  }
  control.overloadAt ??= w.tick + entry.interval
  if (w.tick >= control.overloadAt) {
    control.overloadAt = w.tick + entry.interval
    injure(w, e, entry.damage, e.id)
  }
}

function collect(w: GameWorld, actor: Actor): Shell | undefined {
  const def = w.rules.units[actor.type]!
  const { order, weapon: state } = actor.parts
  const target = order.kind === 'attack' ? w.get(order.target) : undefined
  const weaponId = def.weapons[stage(def, state.heat)]
  const weapon = weaponId ? w.rules.weapons[weaponId] : undefined
  const squared = target ? distanceSquared(position(actor), position(target)) : Infinity
  const inRange =
    target &&
    weapon &&
    squared <= weapon.range ** 2 &&
    actor.owner !== target.owner &&
    visible(w.rules, w.entities(), actor.owner, position(target))
  if (!inRange || !target || !weapon || !weaponId) {
    state.fireAt = null
    state.heat = def.rateDown ? Math.max(0, state.heat - def.rateDown) : 0
    return
  }
  const victim = w.rules.units[target.type]!
  if (
    !weapon.verses[victim.armor] ||
    (weapon.mode === 'control' && (victim.immune || target.parts.control.controller !== null))
  ) {
    stop(actor)
    return
  }
  if (def.thresholds.length) state.heat = Math.min(def.thresholds.at(-1)!, state.heat + def.rateUp)
  if (w.tick < state.readyAt) return
  state.fireAt ??= w.tick + def.windup
  if (w.tick < state.fireAt) return
  state.fireAt = null
  state.readyAt = w.tick + weapon.rof
  const travel = weapon.speed ? Math.ceil(Math.sqrt(squared) / weapon.speed) : 0
  const aim = position(target)
  const due = w.tick + travel
  effect(w, 'weapon:fired', {
    entity: actor.id,
    unit: actor.type,
    owner: actor.owner,
    weapon: weaponId,
    ...position(actor),
    aimX: aim.x,
    aimY: aim.y,
    due,
  })
  return { source: actor.id, owner: actor.owner, weapon: weaponId, due, ...aim }
}

function hit(w: GameWorld, shot: Shell) {
  const weapon = w.rules.weapons[shot.weapon]!
  effect(w, 'weapon:impact', { x: shot.x, y: shot.y, weapon: shot.weapon, source: shot.source })
  for (const e of w.entities()) {
    const dist2 = distanceSquared(position(e), shot)
    if (dist2 > weapon.radius ** 2) continue
    const def = w.rules.units[e.type]!
    if (weapon.mode === 'control') {
      const source = w.get(shot.source)
      if (source && source.owner === shot.owner && weapon.verses[def.armor]) control(w, source, e, weapon)
    } else {
      injure(w, e, hitDamage(weapon, def.armor, Math.floor(Math.sqrt(dist2))), shot.source)
    }
  }
}

export const combat: System<Tactics> = {
  id: 'combat:resolve',
  version: '2',
  after: ['grid:move'],
  update(w) {
    // Gather all shots before applying damage, so simultaneous lethal attacks
    // don't depend on which actor was created first. Shells aim at a fixed cell.
    for (const actor of w.entities()) {
      const shot = collect(w, actor)
      if (shot) w.globals.shots.push(shot)
    }
    const pending: Shell[] = []
    for (const shot of w.globals.shots) {
      if (shot.due > w.tick) pending.push(shot)
      else hit(w, shot)
    }
    w.globals.shots = pending
    for (const actor of w.entities()) overload(w, actor)
    // A later controller can still die of overload or release a captive.
    // Validate targets only once all ownership and death changes are final.
    for (const actor of w.entities()) {
      const order = actor.parts.order
      if (order.kind !== 'attack') continue
      const target = w.get(order.target)
      if (!target || target.owner === actor.owner) stop(actor)
    }
  },
}
