import { strikeFlight } from './specials.js'
import { freeGrapple } from './effects.js'
import { launchWing } from './carrier.js'
import { firingCycle } from './strategy.js'
import { airborne, advanceLift } from './displacement.js'
import { flightTicks } from './trajectory.js'
import { scatter } from './fragments.js'
import { skilled, trained } from './veterancy.js'
import { damageObstacle } from './walls.js'
import { Vicinity } from './spatial.js'
import { allied } from './model.js'
import { damageDeck, damageDeckAround, demolishBridge } from './bridges.js'
import { radiationSite } from './radiation.js'
import { support, warhead } from './effects.js'
import type { System } from '../../packages/simulation/world.js'
import type { Actor, GameWorld, Shell, Tactics } from './model.js'
import { CELL, spawnUnit, facing, distanceSquared, position, stop } from './model.js'
import { control, effect, hitDamage, injure, overload, release } from './combat.js'
import {
  attackAllowed,
  canSee,
  bombardWeapon,
  operational,
  weaponChoice,
  opportunityTarget,
} from './targeting.js'
import {
  footprint,
  intactObstacle,
  pointKey,
  building,
  center,
  powerGrids,
  nearActor,
  service,
  spec,
  tagged,
} from './base.js'
import type { Network } from './base.js'

function fire(
  w: GameWorld,
  e: Actor,
  currentGrid: (owner: number) => Network,
  area: () => Vicinity,
): Shell | undefined {
  const { order, weapon: state } = e.parts,
    s = service(e),
    def = w.rules.units[e.type]!,
    d = spec(w, e)
  let target = order.kind === 'attack' ? w.get(order.target) : undefined
  if (target && service(target).lift?.source === e.id) {
    state.fireAt = null
    return
  }
  if (
    !target &&
    order.kind === 'move' &&
    tagged(w.rules, e.type, 'opportunity') &&
    !def.tags.includes('manual-fire') &&
    s.scanAfter <= w.tick
  ) {
    s.scanAfter = w.tick + 6
    target = opportunityTarget(w, e, area)
  }
  const fixed = order.kind === 'bombard' ? order.destination : undefined
  const choice = fixed ? bombardWeapon(w, e, fixed) : target && weaponChoice(w, e, target)
  if (!choice) {
    if (s.structuralBeam) delete s.structuralBeam
    state.fireAt = null
    state.heat = def.rateDown ? Math.max(0, state.heat - def.rateDown) : 0
    return
  }
  const p = center(w.rules, e),
    aim = target ? nearActor(w, p, target) : (fixed ?? p),
    dist = distanceSquared(p, aim)
  if (
    (target &&
      (!attackAllowed(w, e, target) ||
        !canSee(w, e.owner, target, e, area, order.kind === 'attack' && order.force))) ||
    !operational(w, e, currentGrid) ||
    dist > choice.range ** 2 ||
    dist < choice.meta.minimum ** 2
  ) {
    if (s.structuralBeam) delete s.structuralBeam
    state.fireAt = null
    state.heat = def.rateDown ? Math.max(0, state.heat - def.rateDown) : 0
    if (
      target &&
      (dist < choice.meta.minimum ** 2 || (s.mission?.kind === 'service' && dist > choice.range ** 2))
    )
      stop(e)
    return
  }
  const { weapon, meta, id, air } = choice
  if (
    s.structuralBeam &&
    (order.kind !== 'attack' || s.lastTarget !== target?.id || s.structuralBeam !== id)
  )
    delete s.structuralBeam
  if (s.lastTarget !== (target?.id ?? 0)) {
    s.burst = 0
    s.lastTarget = target?.id ?? 0
    state.fireAt = null
  }
  if (d.turnRate) s.hull ??= s.facing * 32
  s.facing = facing(p, aim)
  if (d.turnRate && d.group !== 'naval' && !tagged(w.rules, e.type, 'turret') && order.kind !== 'move')
    s.hull = s.facing * 32
  if (def.thresholds.length) state.heat = Math.min(def.thresholds.at(-1)!, state.heat + def.rateUp)
  if (w.tick < state.readyAt) return
  state.fireAt ??= w.tick + (s.burst ? 0 : (meta.windup ?? def.windup))
  if (w.tick < state.fireAt) return
  state.fireAt = null
  const launch = d.airWing && (!d.airWing.weapon || d.airWing.weapon === id)
  if (launch && !launchWing(w, e, target, aim)) {
    state.readyAt = w.tick + 5
    return
  }
  if (target && order.kind === 'attack' && def.tags.includes('magnet') && building(spec(w, target)))
    s.structuralBeam = id
  const camouflage = spec(w, e).camouflageDelay
  if (camouflage) s.coverAt = w.tick + 1 + camouflage
  s.burst = (s.burst + 1) % meta.burst
  const cfg = w.rules.strategy!
  const { load, shooters } = choice
  const interval = skilled(w.rules, load.type, load.level, 'rof') ? cfg.veteranRof : 100
  const strength = skilled(w.rules, load.type, load.level, 'firepower') ? cfg.veteranDamage : 100
  if (!s.burst && load.crew) s.gunner = (load.seat + 1) % load.crew.length
  const reload = Math.floor((weapon.rof * interval * load.interval) / (10000 * shooters))
  state.readyAt =
    w.tick + (s.burst ? meta.delay : firingCycle(reload, def.windup, meta, d.fireRatePercent).cooldown)
  if (def.tags.includes('surface-on-fire')) s.surfacedUntil = w.tick + 60
  // A non-final ground attack fires one burst. Obstacle orders run until the
  // obstruction is destroyed, and a final bombardment remains continuous.
  if (!s.burst && order.kind === 'bombard' && !order.obstacle && s.plan?.active?.type === 'order:bombard')
    stop(e)
  if (d.ammo && !--s.ammo) {
    if (s.wing) s.wing.returning = true
    else if (s.sortie?.caller) s.sortie.returning = true
    else s.mission = { kind: 'rearm', target: s.factory }
    stop(e)
  }
  const power = e.owner ? support(w, e, currentGrid) : 0
  const flight = meta.effect === 'airstrike' && target ? cfg.products[load.type]?.strikeTeam : undefined
  const planes = flight ? (load.level === 2 ? flight.elitePlanes : flight.planes) : 0
  const due = flight ? w.tick + flight.arrival : w.tick + flightTicks(dist, weapon.speed, meta.flight)
  if (
    target?.owner &&
    (!def.tags.includes('dive') || def.tags.includes('surface-on-fire')) &&
    !allied(w.rules, target.owner, e.owner)
  ) {
    const at = position(e),
      eco = w.globals.economy!
    const prior = eco.flashes?.find(
      (f) =>
        f.owner === target!.owner &&
        f.x === at.x &&
        f.y === at.y &&
        f.width === d.width &&
        f.height === d.height,
    )
    if (prior) prior.until = w.tick + w.rules.tickRate * 3
    else if (!canSee(w, target.owner, e, target, area, true))
      (eco.flashes ??= []).push({
        ...at,
        width: d.width,
        height: d.height,
        owner: target.owner,
        until: w.tick + w.rules.tickRate * 3,
      })
  }
  effect(
    w,
    'weapon:fired',
    {
      entity: e.id,
      unit: e.type,
      owner: e.owner,
      weapon: id,
      ...p,
      aimX: aim.x,
      aimY: aim.y,
      ...(target ? { target: target.id } : {}),
      ...(planes ? { planes } : {}),
      due,
    },
    undefined,
    area,
  )
  // The carrier orders a launch. Only its aircraft deliver damage.
  if (launch) return
  if (flight && target) {
    // Older rules without an aircraft definition still use a timed flyby.
    const missile = cfg.weapons[flight.weapon]!
    state.readyAt = w.tick + (load.level === 2 ? flight.eliteRecharge : flight.recharge)
    if (flight.aircraft) {
      strikeFlight(w, flight, planes, e.id, e.owner, aim, target.id)
      return
    }
    for (let i = 0; i < planes; i++)
      for (let n = 0; n < missile.burst; n++) {
        w.globals.shots.push({
          source: e.id,
          owner: e.owner,
          weapon: flight.weapon,
          ...aim,
          due: due + i * flight.spacing + n * missile.delay,
          target: target.id,
          intended: target.id,
          air: false,
        })
      }
    return
  }
  const shot: Shell = {
    source: s.sortie?.caller ?? e.id,
    owner: e.owner,
    weapon: id,
    ...aim,
    due,
    air,
    ...(target ? { intended: target.id } : {}),
    multiplier: Math.floor(((strength + power * cfg.prismSupport) * load.damage * s.attackBoost) / 10000),
    ...(target && (meta.homing || !weapon.speed) ? { target: target.id } : {}),
  }
  // Store the payload only on the live projectile. Interception removes
  // it together with the actor, even after a save/load or launcher loss.
  if (meta.missile && due > w.tick) {
    const missile = spawnUnit(w, { ...p, type: meta.missile, owner: e.owner })
    missile.parts.missile = { from: { ...p }, launch: w.tick, shot }
    service(missile).facing = facing(p, aim)
    return
  }
  return shot
}

function impact(w: GameWorld, shot: Shell, area: () => Vicinity) {
  const weapon = w.rules.weapons[shot.weapon]!,
    target = shot.target ? w.get(shot.target) : undefined
  const aim = target ? nearActor(w, shot, target) : { x: shot.x, y: shot.y }
  const meta = w.rules.strategy!.weapons[shot.weapon]!
  if (meta.dislodge && target) freeGrapple(w, target)
  const direct = !weapon.radius && shot.intended ? w.get(shot.intended) : undefined
  const contact =
    target ?? (direct && distanceSquared(nearActor(w, aim, direct), aim) === 0 ? direct : undefined)
  if (!shot.special)
    effect(
      w,
      'weapon:impact',
      {
        ...aim,
        weapon: shot.weapon,
        source: shot.source,
        air: !!shot.air,
        ...(contact ? { target: contact.id } : {}),
      },
      undefined,
      area,
    )
  if (meta.shrapnel && (shot.fragment || (contact && !building(spec(w, contact)))))
    scatter(w, shot, aim, area)
  if (meta.radiation && !shot.air) radiationSite(w, aim, shot.weapon, shot.source)
  if (!shot.air && weapon.mode === 'damage' && weapon.damage > 0) {
    const fields = w.globals.economy!.deposits
    const radius = Math.ceil(weapon.radius / CELL)
    for (let x = aim.x - radius; x <= aim.x + radius; x++)
      for (let y = aim.y - radius; y <= aim.y + radius; y++) {
        const k = pointKey(w, { x, y }),
          f = fields[k]
        if (f && distanceSquared(f, aim) <= weapon.radius ** 2 && --f.amount <= 0) delete fields[k]
      }
  }
  const mapKey = aim.x + aim.y * w.rules.map.width
  const obstacle = w.rules.map.match!.obstacles[mapKey]
  const onDeck =
    !shot.air &&
    w.rules.map.match!.bridges[mapKey] &&
    weapon.mode === 'damage' &&
    !shot.under &&
    !target?.parts.position.under &&
    area()
      .ordered(aim, 0)
      .some(
        (v) =>
          w.get(v.id) &&
          !airborne(w, v) &&
          !position(v).under &&
          !building(spec(w, v)) &&
          distanceSquared(position(v), aim) === 0,
      )
  if (onDeck)
    damageDeckAround(w, aim, Math.floor((weapon.damage * (shot.multiplier ?? 100)) / 100), shot.source)
  if (
    !shot.air &&
    (meta.breach || (obstacle && weapon.mode === 'damage' && tagged(w.rules, obstacle, 'tree')))
  ) {
    const amount = Math.floor((weapon.damage * (shot.multiplier ?? 100)) / 100)
    if (meta.breach && !onDeck && !shot.under && !target?.parts.position.under)
      damageDeck(w, aim, amount, shot.source)
    damageObstacle(w, aim, amount, shot.source)
  }
  if (!weapon.radius && shot.intended && !direct) return
  // Fixed membership and ascending IDs, as in World.entities(). A prior
  // hit or a chained effect may have removed a candidate in the meantime.
  const candidates = direct ? [direct] : area().ordered(aim, Math.floor(weapon.radius / CELL))
  // Ground fire has no intended entity. Resolve its first contact in
  // stable ID order, including warheads that consume a hit without damage.
  let contacted = false
  for (const victim of candidates) {
    if (contacted && !weapon.radius) break
    if (
      !w.get(victim.id) ||
      ((shot.fragment || !meta.affectsAllies) && allied(w.rules, shot.owner, victim.owner))
    )
      continue
    if (airborne(w, victim) !== shot.air) continue
    if (shot.source === victim.id && tagged(w.rules, victim.type, 'suicide')) continue
    const squared = distanceSquared(nearActor(w, aim, victim), aim)
    if (squared > weapon.radius ** 2) continue
    const def = w.rules.units[victim.type]!
    if (def.tags.includes('wall') && !w.rules.strategy!.weapons[shot.weapon]!.breach) continue
    if (meta.shrapnel && !contact && !shot.fragment && !building(spec(w, victim)))
      scatter(w, shot, aim, area)
    contacted = true
    if (weapon.mode === 'control') {
      const source = w.get(shot.source)
      if (
        victim.id === shot.target &&
        source?.owner === shot.owner &&
        weapon.verses[def.armor] &&
        service(victim).shieldUntil <= w.tick
      )
        control(
          w,
          source,
          victim,
          weapon,
          w.rules.strategy!.weapons[shot.weapon]!.effect === 'psi-building' &&
            building(spec(w, victim)) &&
            !tagged(w.rules, victim.type, 'psi-immune'),
        )
      continue
    }
    if (def.tags.includes('repairhut') && victim.id === shot.intended) {
      const planter = w.get(shot.source)
      if (meta.effect === 'bomb') warhead(w, shot, victim, 0)
      else if (planter && shot.weapon === spec(w, planter).demolition)
        demolishBridge(w, victim, shot.source)
      if (planter?.parts.order.kind === 'attack' && planter.parts.order.target === victim.id)
        stop(planter)
      continue
    }
    let base = hitDamage(weapon, def.armor, Math.floor(Math.sqrt(squared)))
    // Each occupied cell contributes its own attenuated blast. Apply a
    // single aggregate hit to avoid multiple deaths and duplicate effects.
    if (weapon.radius && !meta.singleBlast && building(spec(w, victim))) {
      base = 0
      for (const tile of footprint(position(victim), spec(w, victim))) {
        const dist = distanceSquared(tile, aim)
        if (dist <= weapon.radius ** 2) base += hitDamage(weapon, def.armor, Math.floor(Math.sqrt(dist)))
      }
    }
    if (!weapon.verses[def.armor] || warhead(w, shot, victim, base) || !base) continue
    // A direct hit also strikes the foundation supporting the victim.
    // Splash already visits the building and must not count it twice.
    const host =
      !weapon.radius && !shot.air && !building(spec(w, victim))
        ? area()
            .near(aim, 0)
            .find(
              (e) =>
                building(spec(w, e)) && w.get(e.id) && distanceSquared(nearActor(w, aim, e), aim) === 0,
            )
        : undefined
    deal(w, victim, base, shot, area)
    if (
      host &&
      (meta.affectsAllies || !allied(w.rules, shot.owner, host.owner)) &&
      (!tagged(w.rules, host.type, 'wall') || meta.breach)
    ) {
      const hit = hitDamage(weapon, w.rules.units[host.type]!.armor, 0)
      if (hit) deal(w, host, hit, shot, area)
    }
  }
}

function deal(w: GameWorld, victim: Actor, base: number, shot: Shell, area: () => Vicinity) {
  const reduction = trained(w.rules, victim, 'stronger') ? w.rules.strategy!.veteranArmor : 100
  injure(
    w,
    victim,
    Math.max(
      1,
      Math.floor((base * (shot.multiplier ?? 100) * 100) / (reduction * service(victim).armorBoost)),
    ),
    shot.source,
    true,
    area,
    shot.weapon,
    !!shot.special || !!shot.deathExplosion,
    false,
    shot.owner,
  )
}

export function disengage(w: GameWorld, moveLifts = false) {
  // Resolve invalid orders before releasing their victims. A dropped vehicle
  // can kill a second tractor, even one with a smaller id. Repeat until all
  // remaining links are live, without advancing a flight twice.
  let dropped: boolean
  do {
    const lifted: Actor[] = []
    dropped = false
    for (const e of w.entities()) {
      if (service(e).lift) lifted.push(e)
      const mission = service(e).mission
      if (mission?.kind === 'escort' && !w.get(mission.target)) {
        service(e).mission = null
        stop(e)
      }
      const o = e.parts.order
      // A broken target stops even a stationary tower. An unseen change in
      // a remembered tile must not be disclosed through the owner's orders.
      if (
        o.kind === 'bombard' &&
        o.obstacle &&
        !intactObstacle(w, pointKey(w, o.destination)) &&
        canSee(w, e.owner, o.destination, e)
      )
        stop(e)
      if (o.kind !== 'attack') continue
      const target = w.get(o.target)
      if (!target || !attackAllowed(w, e, target)) stop(e)
    }
    for (const e of lifted) if (w.get(e.id) && advanceLift(w, e, moveLifts)) dropped = true
    moveLifts = false
  } while (dropped)
}
export const battleCombat: System<Tactics> = {
  id: 'combat:resolve',
  version: 'battle-8',
  after: ['grid:move'],
  update(w) {
    // No impacts occur until the firing pass has finished. The power
    // grid is invariant throughout it and idle armies need no survey.
    let grids: Map<number, Network> | undefined
    const currentGrid = (owner: number) => (grids ??= powerGrids(w)).get(owner)!
    let index: Vicinity | undefined,
      nextId = 0
    // Firing itself never moves units. Impacts can unload a garrison or
    // pull a target. Rebuild for those changes, filter removals on lookup.
    const area = () => {
      if (!index || nextId !== w.state.nextEntityId) {
        index = new Vicinity(w.rules, [...w.entities()])
        nextId = w.state.nextEntityId
      }
      return index
    }
    const arriving: Actor[] = []
    for (const e of w.entities())
      if (e.parts.missile) {
        if (e.parts.missile.shot.due <= w.tick) arriving.push(e)
      } else if (e.owner || e.parts.order.kind === 'attack') {
        // Idle guns with no pending cooldown work are already in the state
        // the no-target branch of fire() would write back.
        const { weapon, order } = e.parts
        if (
          order.kind === 'idle' &&
          !weapon.heat &&
          weapon.fireAt === null &&
          !e.parts.service?.structuralBeam
        )
          continue
        const shot = fire(w, e, currentGrid, area)
        if (shot) w.globals.shots.push(shot)
      }
    const shots = w.globals.shots
    let kept = 0
    for (const shot of shots) {
      if (shot.due > w.tick) shots[kept++] = shot
      else {
        impact(w, shot, area)
        if (w.rules.strategy!.weapons[shot.weapon]!.effect === 'tractor') index = undefined
        const source = w.get(shot.source)
        if (source && tagged(w.rules, source.type, 'suicide'))
          injure(w, source, source.parts.health.hp, source.id)
      }
    }
    shots.length = kept
    // Anti-air hits on the last tick still count.
    for (const e of arriving) {
      if (!w.get(e.id)) continue
      w.remove(e.id)
      impact(w, e.parts.missile!.shot, area)
    }
    for (const e of w.entities()) {
      if (!e.owner) continue
      const c = e.parts.control
      if (c.links.length || c.overloadAt !== null) {
        overload(w, e)
        if (!w.get(e.id)) continue
      }
      const def = w.rules.units[e.type]!
      const cfg = w.rules.strategy!
      if (
        w.tick % cfg.selfHealDelay === 0 &&
        (trained(w.rules, e, 'self_heal') || def.tags.includes('selfheal'))
      ) {
        e.parts.health.hp = Math.min(
          def.hp,
          e.parts.health.hp + (cfg.selfHealAmount || Math.max(1, Math.floor(def.hp / 100))),
        )
      }
      if (c.controller !== null) {
        const owner = w.get(c.controller)
        if (
          owner &&
          distanceSquared(position(owner), position(e)) > (32 * CELL) ** 2 &&
          tagged(w.rules, owner.type, 'tether')
        ) {
          // Mobile controllers can be separated from their captives.
          release(w, e)
        }
      }
    }
    disengage(w, true)
  },
}
