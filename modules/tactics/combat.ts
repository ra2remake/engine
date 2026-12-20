import { airborne } from './displacement.js'
import { siteChanged } from './site-event.js'
import { survivors } from './crew.js'
import type { Vicinity } from './spatial.js'
import type { DeepReadonly } from '../../packages/contracts/data.js'
import type { EventFields } from '../../packages/contracts/protocol.js'
import type { System } from '../../packages/simulation/world.js'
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

// Nonnegative integer arithmetic. Use one exact division for the distance
// modifier so an intermediate float cannot change the final hit point.
export function hitDamage(weapon: DeepReadonly<Weapon>, armor: string, distance: number): number {
  const ratio = weapon.verses[armor] ?? 0
  if (distance > weapon.radius || !ratio || weapon.mode !== 'damage') return 0
  const base = Math.floor((weapon.damage * ratio) / 100)
  if (!distance || !base) return base
  const scale = 100 * weapon.radius - (100 - weapon.edgePercent) * distance
  const damage = Number((BigInt(base) * BigInt(scale)) / BigInt(100 * weapon.radius))
  return damage === 0 && scale * 4 >= 100 * weapon.radius ? 1 : damage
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
      distanceSquared(position(observer), data) <= (w.rules.units[observer.type]!.sight * CELL) ** 2 &&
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

export function release(w: GameWorld, e: Actor) {
  const c = e.parts.control
  if (c.controller === null) return
  const previous = w.get(c.controller)
  if (previous) previous.parts.control.links = previous.parts.control.links.filter((id) => id !== e.id)
  c.controller = null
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
) {
  const controller = source.parts.control
  if (
    allied(w.rules, source.owner, target.owner) ||
    target.parts.control.controller !== null ||
    controller.controller !== null ||
    target.parts.control.links.length ||
    (w.rules.units[target.type]!.immune && !bypassImmunity)
  )
    return
  if (!weapon.unlimited && controller.links.length >= weapon.damage) {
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
  stop(source)
  effect(
    w,
    'control:acquired',
    { entity: target.id, owner: source.owner, source: source.id, ...position(target) },
    target.parts.control.originalOwner,
  )
}
// Resolve a wreck independently of the removed unit. Both the client and the
// delayed ground hit use this same endpoint and tick, including at map edges.
function fallingAircraft(w: GameWorld, e: Actor) {
  const status = e.parts.service
  if (!status || status.parked || !tagged(w.rules, e.type, 'airport-bound')) return {}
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
) {
  if (
    !damage ||
    (w.rules.map.match?.invincibleTech && tagged(w.rules, target.type, 'tech-site')) ||
    !w.get(target.id) ||
    (!fatal &&
      ((target.parts.service?.shieldUntil ?? 0) > w.tick ||
        (w.rules.strategy && tagged(w.rules, target.type, 'invulnerable'))))
  )
    return
  const hp = target.parts.health
  const taken = Math.min(hp.hp, damage)
  hp.hp -= taken
  const status = target.parts.service
  if (status) {
    const aggressor = w.get(source)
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
    if (status.infected && source !== status.infected.source) status.infected.damaged = true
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
          ...(status.deployed ? { deployed: true } : {}),
          parked: status.parked || landedEmplacement(w.rules, target),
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
      service(target).passengers.length &&
      tagged(w.rules, target.type, 'garrison') &&
      hp.hp * 3 <= w.rules.units[target.type]!.hp
    )
      disembark(w, target, false)
    if (hp.hp <= 0) {
      const d = spec(w, target)
      const charge = service(target).bomb
      if (charge?.weapon && charge.owner !== undefined) {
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
      // Queue the explosion on the next tick. Chains cannot recursively
      // damage a unit that has already been removed in the current impact.
      if (
        d.deathWeapon &&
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
          interruptOrders(worker)
          worker.owner = worker.parts.control.originalOwner = killer?.owner ?? 0
          slave.factory = slave.cargo = slave.cargoValue = 0
        }
      const passengers = service(target).passengers
      if (
        passengers.length &&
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
        const value =
          w.rules.units[target.type]!.cost + lost.reduce((n, p) => n + w.rules.units[p.type]!.cost, 0)
        house(w, owner).killed += 1 + lost.length
        if (killer?.owner === owner && w.rules.strategy.products[killer.type]!.trainable) {
          const self = w.rules.units[killer.type]!
          service(killer).xp = Math.min(
            self.cost * w.rules.strategy.veteranRatio * 2,
            service(killer).xp + value,
          )
        }
      }
    }
  }
  if (hp.hp > 0) return
  const crash =
    w.rules.strategy && (!weapon || w.rules.strategy.weapons[weapon]?.effect !== 'erase')
      ? fallingAircraft(w, target)
      : {}
  detach(w, target)
  w.remove(target.id)
  survivors(w, target, data.owner, false)
  if (w.rules.strategy && building(spec(w, target))) siteChanged(w, target, 'destroy')
  effect(w, 'unit:destroyed', { ...data, ...crash }, undefined, area)
}

export function detach(w: GameWorld, target: Actor) {
  const c = target.parts.control
  for (const id of c.links.slice()) {
    const captive = w.get(id)
    if (captive) release(w, captive)
  }
  if (c.controller !== null) {
    const owner = w.get(c.controller)
    if (owner) owner.parts.control.links = owner.parts.control.links.filter((id) => id !== target.id)
  }
  c.links = []
  c.controller = null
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
