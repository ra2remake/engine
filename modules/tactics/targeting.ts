import type { Row } from './observation.js'
import { airborne } from './displacement.js'
import { submerged, disguise, concealed, recognizesUniform, pursuesSpy } from './disguise.js'
import { nearestBridge, passengerWeapon, tractorTarget } from './interaction.js'
import { exploredCell } from './visibility.js'
import { Vicinity } from './spatial.js'
import { allied } from './model.js'
import type { GameWorld, Actor, ReadActor, ReadRules, Point } from './model.js'
import { CELL, distanceSquared, position, stage, stop, haltForAttack } from './model.js'
import {
  surface,
  footprint,
  pointKey,
  building,
  house,
  gridFor,
  center,
  nearActor,
  nearest,
  service,
  spec,
  tagged,
} from './base.js'
import type { Network } from './base.js'
import { navigate } from './harvest.js'

import { rank, experienceLevel } from './veterancy.js'
export { rank } from './veterancy.js'
export function detection(
  rules: ReadRules,
  viewer: ReadActor,
  victim: ReadActor,
  masked = false,
  sensorOnline = true,
) {
  const sight = rules.units[viewer.type]!.sight
  if (masked) return tagged(rules, viewer.type, 'detect-disguise') ? sight : 0
  if (tagged(rules, victim.type, 'dive'))
    return sensorOnline && tagged(rules, viewer.type, 'radar')
      ? Math.max(sight, rules.strategy!.products[viewer.type]!.sensors)
      : sight
  if (tagged(rules, victim.type, 'submerged'))
    return Math.max(1, Math.min(sight, rules.strategy!.products[viewer.type]!.sensors))
  return tagged(rules, viewer.type, 'detector') ? sight : 1
}
function stance(w: GameWorld, e: ReadActor) {
  const policy = w.rules.behaviors?.[e.type]?.[e.owner ? 'player' : 'neutral']
  if (policy && policy !== 'default') return policy
  if (e.owner) return 'default'
  return w.rules.map.match!.neutralPolicies?.[e.parts.service?.neutral ?? 'neutral'] ?? 'pursue'
}
function engages(w: GameWorld, e: Actor, target: Actor) {
  const policy = stance(w, e)
  if (policy === 'passive' || (policy === 'retaliate' && service(e).retaliation !== target.id))
    return false
  if (e.owner && target.owner) return true
  if (!e.owner && !target.owner) return false
  if (e.owner) return w.rules.map.match!.playersAttackNeutral || service(e).retaliation === target.id
  return true
}
export function canSee(
  w: GameWorld,
  owner: number,
  subject: ReadActor | Point,
  viewer?: ReadActor,
  area?: () => Vicinity,
  force = false,
) {
  const target = 'parts' in subject ? subject : undefined
  if (
    target &&
    (allied(w.rules, target.owner, owner) ||
      (target.owner &&
        target.parts.service?.buildUntil === undefined &&
        tagged(w.rules, target.type, 'superweapon')))
  )
    return true
  const d = target ? spec(w, target) : { width: 1, height: 1 }
  const at = 'parts' in subject ? position(subject) : subject
  const cover = target && disguise(w.rules, target, w.tick)
  if (!force && cover && cover !== 'tree' && allied(w.rules, owner, cover.owner)) {
    // A scan, an ally's dog or a satellite never grants this attacker a
    // licence to fire on a soldier wearing a friendly uniform.
    return (
      !!viewer &&
      viewer.owner === owner &&
      recognizesUniform(w.rules, viewer) &&
      distanceSquared(center(w.rules, viewer), at) <= (w.rules.units[viewer.type]!.sight * CELL) ** 2
    )
  }
  const masked = cover === 'tree'
  const hidden = target && (masked || concealed(w.rules, target, w.tick))
  const diving = !!target && tagged(w.rules, target.type, 'dive')
  // The attacking unit is its own spotter for most direct shots. In a
  // firefight this avoids scanning every temporary flash from every gun.
  if (viewer && owner && viewer.owner === owner && !hidden && !diving) {
    const p = center(w.rules, viewer)
    if (distanceSquared(p, nearest(p, at, d)) <= (w.rules.units[viewer.type]!.sight * CELL) ** 2)
      return true
  }
  // Once the whole map is explored, only a live jammer can obscure
  // a normal contact. The phase-local index includes all gap generators.
  if (
    !hidden &&
    owner &&
    area &&
    w.rules.map.match!.fogOfWar === false &&
    w.rules.map.match!.explored &&
    !house(w, owner).shroudedAt &&
    !area().screens.length
  )
    return true
  const touches = (p: Point, width: number, height: number) =>
    at.x + d.width >= p.x && at.x <= p.x + width && at.y + d.height >= p.y && at.y <= p.y + height
  if (!diving || !submerged(target!, w.tick))
    for (const f of w.globals.economy!.flashes ?? [])
      if (f.until > w.tick && allied(w.rules, owner, f.owner) && touches(f, f.width, f.height))
        return true
  for (const scan of w.globals.economy!.scans)
    if (
      allied(w.rules, scan.owner, owner) &&
      distanceSquared(scan.target, nearest(scan.target, at, d)) <= (scan.range * CELL) ** 2
    )
      return true
  // A forced shot may target an apparent soldier in view. A tree carries
  // no selectable id and can only be shelled at its projected cell.
  const sees = (ally: ReadActor) => {
    if (ally.parts.missile) return false
    const p = center(w.rules, ally)
    const rad =
      target && (hidden || diving)
        ? detection(
            w.rules,
            ally,
            target,
            masked,
            !tagged(w.rules, ally.type, 'radar') ||
              !!(
                ally.owner &&
                (ally.parts.service?.disabledUntil ?? 0) <= w.tick &&
                !gridFor(w, ally.owner).low
              ),
          )
        : w.rules.units[ally.type]!.sight
    return (!masked || rad > 0) && distanceSquared(p, nearest(p, at, d)) <= (rad * CELL) ** 2
  }
  // An attacking unit is usually its own spotter. Other observers are
  // still needed for long-range weapons and detecting hidden targets.
  if (viewer && !owner) {
    const behavior = stance(w, viewer)
    const order = viewer.parts.order
    return (
      sees(viewer) ||
      (!hidden &&
        (behavior === 'hunt' ||
          (behavior === 'pursue' && order.kind === 'attack' && order.target === target?.id)))
    )
  }
  if (viewer?.parts.service?.guard && !hidden) {
    const pos = center(w.rules, viewer)
    if (
      distanceSquared(pos, nearest(pos, at, d)) <=
      ((w.rules.units[viewer.type]!.sight + 2) * CELL) ** 2
    )
      return true
  }
  if (!owner) return false
  if (viewer && viewer.owner === owner && sees(viewer)) return true
  const index = area?.()
  const viewers = index?.viewers(at, d.width, d.height) ?? w.entities()
  for (const ally of viewers) if (allied(w.rules, ally.owner, owner) && sees(ally)) return true
  if (hidden) return false
  const match = w.rules.map.match!
  const memory = w.globals.economy!.exploration?.[owner]
  let explored =
    match.fogOfWar === false && !!match.explored && !w.globals.economy!.houses[owner]?.shroudedAt
  if (memory)
    for (const cell of footprint(at, d)) {
      if (exploredCell(memory, pointKey(w, cell))) {
        explored = true
        break
      }
    }
  for (const e of index?.launchers ?? w.entities())
    if (
      e.owner &&
      tagged(w.rules, e.type, 'superweapon') &&
      touches(position(e), spec(w, e).width, spec(w, e).height)
    )
      return true
  if (!explored && house(w, owner).revealUntil <= w.tick) {
    let satellite = false
    for (const ally of index?.satellites ?? w.entities())
      if (
        ally.owner === owner &&
        tagged(w.rules, ally.type, 'satellite') &&
        gridFor(w, ally.owner).providers.has('satellite')
      ) {
        satellite = true
        break
      }
    if (!satellite) return false
  }
  // A building can straddle a gap field. Use the same visible footprint
  // as the observer, including the intersection of multiple gap fields.
  let cells: Point[] | undefined
  for (const screen of index?.screens ?? w.entities()) {
    const jammer = spec(w, screen)
    if (
      !screen.owner ||
      allied(w.rules, owner, screen.owner) ||
      !jammer.gapRadius ||
      service(screen).disabledUntil > w.tick
    )
      continue
    const origin = center(w.rules, screen),
      radius = (jammer.gapRadius * CELL) ** 2
    if (distanceSquared(origin, nearest(origin, at, d)) > radius || gridFor(w, screen.owner).low) continue
    if (!cells) {
      const all =
        (match.fogOfWar === false && match.explored && !house(w, owner).shroudedAt) ||
        house(w, owner).revealUntil > w.tick ||
        gridFor(w, owner).providers.has('satellite')
      cells = [...footprint(at, d)].filter((p) => all || exploredCell(memory, pointKey(w, p)))
    }
    cells = cells.filter((p) => distanceSquared(p, origin) > radius)
    if (!cells.length) return false
  }
  return true
}

function water(rules: ReadRules, p: Point) {
  const cell = rules.map.tiles[p.y]?.[p.x]
  return !!cell && !!rules.terrain[cell]!.marine
}
function canEngage(
  rules: ReadRules,
  actor: string,
  victim: string | undefined,
  at: Point,
  secondary: boolean,
  surfaced = false,
) {
  const def = rules.strategy!.products[actor]!
  if (
    !water(rules, at) &&
    !(victim && rules.strategy!.products[victim]!.marine && !tagged(rules, victim, 'amphibious'))
  ) {
    return def.landTarget === 'both' || (def.landTarget === 'secondary' && secondary)
  }
  const submerged = !!victim && tagged(rules, victim, 'submerged')
  const organic = !!victim && tagged(rules, victim, 'organic')
  switch (def.waterTarget) {
    case 'surface':
      return !submerged || surfaced
    case 'depth-secondary':
      return secondary === submerged
    case 'submerged':
      return submerged
    case 'organic-secondary':
      return secondary === organic
    case 'hull-secondary':
      return (
        secondary ===
        (!!victim &&
          rules.strategy!.products[victim]!.marine &&
          !organic &&
          !tagged(rules, victim, 'amphibious'))
      )
    case 'never':
      return false
    case 'primary':
      return !secondary
    case 'both':
      return true
  }
}

interface Loadout {
  primary: string
  secondary: string
  antiAir: string
  demolition: string
  bonus: number
  fixed: number
  damage: number
  interval: number
  type: string
  level: number
  seat: number
  crew?: Loadout[]
}
function effectiveRange(load: Loadout, range: number) {
  return (load.fixed || range) + load.bonus
}
export function bombardWeapon(w: GameWorld, e: Actor, at: Point) {
  const set = armament(w, e)
  if (!set) return null
  let id = set.primary
  if (!canEngage(surface(w), e.type, undefined, at, false)) {
    if (!set.secondary || !canEngage(surface(w), e.type, undefined, at, true)) return null
    id = set.secondary
  }
  if (!id) return null
  const meta = w.rules.strategy!.weapons[id]!,
    weapon = w.rules.weapons[id]!
  if (
    !meta.ground ||
    weapon.mode !== 'damage' ||
    !['damage', 'flame', 'prism', 'radiation', 'virus'].includes(meta.effect)
  )
    return null
  return {
    id,
    weapon,
    meta,
    range: effectiveRange(set, weapon.range),
    air: false,
    load: set,
    shooters: 1,
  }
}

// Select a slot before applying its rank variant. Promotion must never
// replace a deployed weapon with an unrelated primary or reset a heat stage.
function armament(w: GameWorld, e: Actor): Loadout | null {
  return loadout(
    w.rules,
    e.type,
    service(e),
    rank(w.rules, e),
    stage(w.rules.units[e.type]!, e.parts.weapon.heat),
    tagged(w.rules, e.type, 'tesla') && coilCharged(w, e),
  )
}
interface FiringState {
  deployed: boolean
  passengers: readonly { type: string; xp: number }[]
  gunner?: number
}
function loadout(
  rules: ReadRules,
  type: string,
  s: FiringState,
  level: number,
  heat: number,
  boosted: boolean,
): Loadout | null {
  const cfg = rules.strategy!,
    d = cfg.products[type]!,
    u = rules.units[type]!,
    elite = level === 2
  const occupied = tagged(rules, type, 'garrison') || (building(d) && tagged(rules, type, 'open'))
  if ((occupied && !s.passengers.length) || (s.deployed && u.tags.includes('desolator'))) return null
  let primary = (elite && (d.eliteStages[heat] || (!heat && d.elite))) || u.weapons[heat] || ''
  let secondary = (elite && d.eliteSecondary) || d.secondary
  if (u.tags.includes('carrier-plane')) secondary = ''
  if (s.passengers.length && d.passengerWeapons.length) {
    primary = passengerWeapon(rules, type, s.passengers[0]!.type, elite) || primary
  } else if (s.deployed && d.alternate) {
    primary = (elite && d.eliteSecondary) || d.alternate
    secondary = ''
  } else if (d.alternate) secondary = ''
  const charged = boosted && secondary
  const set: Loadout = {
    primary: charged ? secondary : primary,
    secondary,
    demolition: charged ? '' : d.demolition,
    antiAir: (elite && d.eliteAntiAir[heat]) || d.antiAir[heat] || secondary,
    bonus: 0,
    fixed: 0,
    damage: 100,
    interval: 100,
    type,
    level,
    seat: -1,
  }
  if (!s.passengers.length || (!occupied && !tagged(rules, type, 'open'))) return set
  const bunker = tagged(rules, type, 'tankbunker')
  const troops = occupied && !bunker
  const guns: Loadout[] = []
  if (!occupied && set.primary) guns.push(set)
  for (const passenger of s.passengers) {
    const id = passenger.type,
      card = cfg.products[id]!,
      base = rules.units[id]!
    const grade = experienceLevel(rules, id, passenger.xp)
    const special = grade === 2
    const main =
      (troops && ((special && card.eliteOccupy) || card.occupy)) ||
      (!occupied && card.alternate && ((special && card.eliteSecondary) || card.alternate)) ||
      (special && card.elite) ||
      base.weapons[0]
    if (!main) continue
    const side = troops || card.alternate ? '' : (special && card.eliteSecondary) || card.secondary
    guns.push({
      primary: main,
      secondary: side,
      antiAir: (special && card.eliteAntiAir[0]) || card.antiAir[0] || side,
      demolition: occupied ? '' : card.demolition,
      type: id,
      level: grade,
      seat: guns.length,
      damage: troops ? cfg.occupyDamage : bunker ? cfg.bunkerDamage : cfg.openDamage,
      interval: troops ? cfg.occupyRof : bunker ? cfg.bunkerRof : 100,
      fixed: troops ? cfg.occupyRange * CELL : 0,
      bonus:
        (troops
          ? cfg.occupyRange
            ? Math.floor((Math.max(d.width, d.height) - 1) / 2)
            : 2
          : bunker
            ? cfg.bunkerRange
            : cfg.openRange) * CELL,
    })
  }
  if (!guns.length) return null
  // Keep passenger order stable for unloading. A cursor advances only on a
  // completed burst. Ineligible seats cannot block another rider's target.
  const first = guns[(s.gunner ?? 0) % guns.length]!
  return { ...first, crew: guns }
}

function maximumRange(w: GameWorld, set: Loadout): number {
  if (set.crew) return set.crew.reduce((max, gun) => Math.max(max, maximumRange(w, gun)), 0)
  let max = 0
  for (const id of [set.primary, set.demolition, set.secondary, set.antiAir])
    if (id) max = Math.max(max, w.rules.weapons[id]!.range)
  return effectiveRange(set, max)
}
export function weaponChoice(w: GameWorld, e: Actor, victim: Actor) {
  return choose(w, e, victim, armament(w, e))
}
function choose(w: GameWorld, e: Actor, victim: Actor, set: Loadout | null) {
  if (!set?.crew) return chooseGun(w, e, victim, set)
  const crew = set.crew
  const start = (service(e).gunner ?? 0) % crew.length
  const p = center(w.rules, e),
    dist = distanceSquared(p, nearActor(w, p, victim))
  let first = null,
    ready = null,
    shooters = 0
  for (let i = 0; i < crew.length; i++) {
    const index = (start + i) % crew.length
    const gun = chooseGun(w, e, victim, crew[index]!)
    if (!gun) continue
    first ??= gun
    if (dist > gun.range ** 2 || dist < gun.meta.minimum ** 2) continue
    if (!ready) ready = { ...gun, load: { ...gun.load, seat: index, crew } }
    shooters++
  }
  if (ready) ready.shooters = shooters
  return ready ?? first
}
function chooseGun(w: GameWorld, e: Actor, victim: Actor, set: Loadout | null) {
  const holding = service(victim).lift?.source === e.id
  return resolveGun(surface(w), e.type, victim, position(victim), set, {
    borrowed: e.parts.control.controller !== null,
    air: !holding && airborne(w, victim),
    surfaced: tagged(w.rules, victim.type, 'dive')
      ? !submerged(victim, w.tick)
      : victim.parts.weapon.readyAt > w.tick,
    bomb: !!service(victim).bomb,
    controlled: victim.parts.control.controller !== null || !!victim.parts.control.links.length,
  })
}

// UI callers supply only their seat's projected information. Do not look up
// the actual identity, orders or cargo of an enemy contact for a cursor.
export function canTarget(rules: ReadRules, unit: Row, victim: Row) {
  const own = unit.own,
    m = unit.combat,
    v = victim.combat
  if (!own || !m || unit.id === victim.id || m.lifted || m.phasing) return false
  if (
    tagged(rules, unit.type, 'airport-bound') &&
    rules.strategy!.products[unit.type]!.ammo &&
    own.status?.ammo === 0
  )
    return false
  const state = { deployed: m.deployed, passengers: own.status?.crew ?? [] }
  const set = loadout(rules, unit.type, state, m.rank, own.stage, false)
  if (!set) return false
  const air = !!v?.lifted
    ? m.tractor?.target !== victim.id
    : !!v?.landing || (rules.units[victim.type]!.movement === 'air' && !v?.parked)
  const permits = (gun: Loadout) => {
    const choice = resolveGun(rules, unit.type, victim, victim, gun, {
      borrowed: !!m.controlled,
      air,
      surfaced: !rules.units[victim.type]!.tags.includes('submerged') || !!v?.surfaced,
      bomb: !!victim.combat?.bomb,
      controlled: !!v?.controlled || !!victim.own?.controllers,
    })
    return !!choice && !(choice.weapon.mode === 'control' && allied(rules, unit.owner, victim.owner))
  }
  return set.crew ? set.crew.some(permits) : permits(set)
}
interface TargetState {
  borrowed: boolean
  air: boolean
  surfaced: boolean
  bomb: boolean
  controlled: boolean
}
function resolveGun(
  rules: ReadRules,
  type: string,
  victim: { type: string; owner: number },
  at: Point,
  set: Loadout | null,
  { borrowed, air, surfaced, bomb, controlled }: TargetState,
) {
  const def = rules.units[victim.type]!,
    target = rules.strategy!.products[victim.type]!
  if (!set) return null
  const hut = def.tags.includes('repairhut')
  if (hut) {
    if (
      rules.map.match?.solidBridges ||
      !rules.strategy!.bridgeStrength ||
      nearestBridge(rules, at) === undefined
    )
      return null
  } else if (
    def.tags.includes('invulnerable') ||
    (rules.map.match?.invincibleTech && def.tags.includes('tech-site'))
  )
    return null
  // Open-topped transports use each passenger's weapon domains.
  type = set.type
  const unit = rules.units[type]!,
    d = rules.strategy!.products[type]!
  const primary =
    set.demolition && building(target) && !def.tags.includes('c4-proof') ? set.demolition : set.primary
  const magnet = unit.tags.includes('magnet')
  if (magnet && !building(target) && !tractorTarget(rules, victim.type)) return null
  let result = null,
    score = 0
  for (const id of [primary, air ? set.antiAir : set.secondary]) {
    if (!id) continue
    if (!air && !canEngage(rules, type, victim.type, at, id === set.secondary, surfaced)) continue
    if (
      id === set.secondary &&
      id !== primary &&
      (unit.tags.includes('tesla') || unit.tags.includes('prism'))
    )
      continue
    const weapon = rules.weapons[id]!,
      meta = rules.strategy!.weapons[id]!
    if (meta.effect === 'tractor' && !tractorTarget(rules, victim.type)) continue
    if (magnet && (meta.effect === 'tractor') === building(target)) continue
    // RA2 C4 is reserved for structures and ship hulls. YR also permits
    // the secondary against ground vehicles via its ground flag.
    const demolition = id === set.demolition && (building(target) || target.marine)
    if (meta.effect === 'drone-repair' || (air ? !meta.air : !meta.ground && !demolition)) continue
    if (def.tags.includes('wall') && !meta.breach) continue
    if (meta.effect === 'depth-charge' && !def.tags.includes('submerged')) continue
    if (
      meta.effect === 'drain' &&
      (!building(target) ||
        !victim.owner ||
        !(
          target.power > 0 ||
          def.tags.includes('refinery') ||
          (target.group === 'defense' && !def.tags.includes('superweapon') && def.weapons.length)
        ))
    )
      continue
    if (def.tags.includes('c4-proof') && id === d.demolition) continue
    if (meta.effect === 'squid' && target.group !== 'naval') continue
    if (meta.effect === 'bomb' && bomb) continue
    if (hut && id !== set.demolition && meta.effect !== 'bomb') continue
    const verses = hut ? 100 : (weapon.verses[def.armor] ?? 0)
    if (!verses) continue
    const override =
      meta.effect === 'psi-building' && building(target) && !def.tags.includes('psi-immune')
    if (
      weapon.mode === 'control' &&
      ((def.immune && !override) || controlled || !victim.owner || borrowed)
    )
      continue
    const special = meta.effect === 'airstrike' || meta.effect === 'squid' || meta.effect === 'drain'
    const value =
      weapon.mode === 'control' || special ? 1e12 : (weapon.damage * verses * meta.burst) / weapon.rof
    if (value <= score) continue
    score = value
    const range = effectiveRange(set, weapon.range)
    result = { id, weapon, meta, range, air, load: set, shooters: 1 }
  }
  return result
}

// Ordinary guard fire ignores economic targets and empty civilian
// buildings. A staffed firing position is an active defence.
function defends(w: GameWorld, target: Actor) {
  const d = spec(w, target)
  return (
    !building(d) ||
    (d.group === 'defense' &&
      !tagged(w.rules, target.type, 'wall') &&
      !!(w.rules.units[target.type]!.weapons.length || d.secondary)) ||
    (service(target).passengers.length > 0 &&
      (tagged(w.rules, target.type, 'garrison') || tagged(w.rules, target.type, 'open')))
  )
}
// Moving fire uses the first eligible ID, while ordinary acquisition
// uses the best distance score. Both apply exact range and vision tests.
export function opportunityTarget(w: GameWorld, e: Actor, area: () => Vicinity) {
  const set = armament(w, e)
  if (!set) return
  const at = position(e),
    range = maximumRange(w, set)
  for (const enemy of area().ordered(at, Math.floor(range / CELL))) {
    if (!engages(w, e, enemy) || allied(w.rules, e.owner, enemy.owner) || !defends(w, enemy)) continue
    const dist = distanceSquared(at, nearActor(w, at, enemy))
    if (dist > range ** 2) continue
    const choice = choose(w, e, enemy, set)
    if (
      choice &&
      choice.meta.effect !== 'tractor' &&
      dist <= choice.range ** 2 &&
      canSee(w, e.owner, enemy, e, area)
    )
      return enemy
  }
  return undefined
}

function coilCharged(w: GameWorld, e: Actor) {
  for (const a of w.entities()) {
    if (
      a.owner === e.owner &&
      tagged(w.rules, a.type, 'charger') &&
      service(a).disabledUntil <= w.tick &&
      distanceSquared(center(w.rules, e), position(a)) <= (3 * CELL) ** 2
    )
      return true
  }
  return false
}

export function rescueGrapple(w: GameWorld, e: Actor, target: Actor) {
  const parasite = service(target).infected
  return (
    !!parasite &&
    tagged(w.rules, e.type, 'dolphin') &&
    w.rules.strategy!.products[parasite.type]?.group === 'naval'
  )
}
// Only a deliberate, explicit order may keep a friendly unit as a target.
// Autonomous scans and opportunity fire still exclude every ally.
export function attackAllowed(w: GameWorld, e: Actor, target: Actor) {
  const order = e.parts.order
  return (
    target.id !== e.id &&
    (!allied(w.rules, e.owner, target.owner) ||
      service(e).chaosUntil > w.tick ||
      rescueGrapple(w, e, target) ||
      (order.kind === 'attack' && order.target === target.id && order.force === true))
  )
}
export function operational(w: GameWorld, e: Actor, currentGrid: (owner: number) => Network) {
  const s = service(e),
    d = spec(w, e)
  if (
    (s.sortie && (!s.sortie.caller || s.sortie.returning)) ||
    (s.factory && tagged(w.rules, e.type, 'worker')) ||
    s.frozenUntil > w.tick ||
    s.lift ||
    (s.buildUntil ?? 0) > w.tick ||
    (s.takeoff?.end ?? 0) > w.tick
  )
    return false
  if (!e.owner) return stance(w, e) !== 'passive' && s.disabledUntil <= w.tick && (!d.ammo || s.ammo > 0)
  if (s.disabledUntil > w.tick || (d.ammo && s.ammo <= 0)) return false
  // Ordinary weapons do not need the house network. Defer the combat
  // phase's survey until a unit with a power dependency actually fires.
  const robot = tagged(w.rules, e.type, 'robot')
  if (!robot && !d.powered) return true
  const grid = currentGrid(e.owner)
  if (robot && (!grid.providers.has('robot-control') || grid.low)) return false
  return !grid.low || (tagged(w.rules, e.type, 'tesla') && coilCharged(w, e))
}

export function acquire(w: GameWorld, grids: Map<number, Network>) {
  const currentGrid = (owner: number) => grids.get(owner)!
  const contestants: Actor[] = []
  const owners = new Set<number>()
  for (const e of w.entities()) {
    if (e.owner) owners.add(e.owner)
    if (e.owner || defends(w, e)) contestants.push(e)
  }
  // Keep scan scheduling unchanged, but skip spatial searches when a
  // house has no possible opponents. Neutral retaliation and chaos are
  // individual exceptions even in a one-team practice game.
  const opponents = new Set<number>()
  for (const owner of owners)
    for (const other of owners)
      if (!allied(w.rules, owner, other)) {
        opponents.add(owner)
        break
      }
  let index: Vicinity | undefined
  const area = () => (index ??= new Vicinity(w.rules, contestants))
  for (const e of contestants) {
    const s = service(e),
      d = spec(w, e),
      unit = w.rules.units[e.type]!
    const order = e.parts.order,
      advance = s.mission?.kind === 'advance' ? s.mission : null
    if (!operational(w, e, currentGrid)) {
      e.parts.weapon.fireAt = null
      continue
    }
    if (s.yielding || s.parked || order.kind === 'bombard') continue
    if (order.kind === 'attack') {
      const target = w.get(order.target)
      if (
        target &&
        (!s.automatic || ((s.guard || defends(w, target)) && engages(w, e, target))) &&
        attackAllowed(w, e, target) &&
        weaponChoice(w, e, target) &&
        canSee(w, e.owner, target, e, area, order.force) &&
        s.blocked < 4
      )
        continue
      stop(e)
      s.blocked = 0
    }
    if (s.wing || s.sortie) continue
    if (advance && e.parts.order.kind === 'idle') navigate(e, advance.target)
    if (
      unit.tags.includes('manual-fire') ||
      (!unit.weapons.length && !d.secondary && !s.passengers.length)
    ) {
      delete s.guard
      continue
    }
    if (e.parts.order.kind === 'move' && !advance) continue
    if (
      s.mission &&
      !advance &&
      s.mission.kind !== 'gather' &&
      s.mission.kind !== 'escort' &&
      s.mission.kind !== 'service'
    )
      continue
    if (s.scanAfter > w.tick) continue
    s.scanAfter = w.tick + 5
    if (
      e.owner &&
      !opponents.has(e.owner) &&
      !s.retaliation &&
      !w.rules.map.match!.playersAttackNeutral &&
      s.chaosUntil <= w.tick
    ) {
      delete s.guard
      continue
    }
    const set = armament(w, e)
    if (!set) {
      delete s.guard
      continue
    }
    const p = center(w.rules, e)
    const behavior = stance(w, e)
    const hunt = behavior === 'hunt' && !!unit.speed
    const pursue = behavior === 'pursue' || behavior === 'sight'
    const patrol =
      s.guard || !e.owner || pursue || s.retaliation || w.rules.map.match!.playersAttackNeutral
    const radius = (unit.sight + (s.guard ? 2 : 0)) * CELL
    const reach = hunt
      ? Infinity
      : patrol
        ? Math.max(radius, maximumRange(w, set))
        : Math.min(
            (unit.sight + 15) * CELL,
            Math.max(
              maximumRange(w, set),
              (advance || (unit.speed && recognizesUniform(w.rules, e))) && !s.deployed
                ? unit.sight * CELL
                : 0,
            ),
          )
    let best: Actor | null = null,
      score = Infinity
    for (const target of hunt ? contestants : area().near(p, Math.floor(reach / CELL))) {
      if (
        e.id === target.id ||
        (allied(w.rules, e.owner, target.owner) && s.chaosUntil <= w.tick) ||
        !engages(w, e, target)
      )
        continue
      const dist = distanceSquared(p, nearActor(w, p, target))
      if (
        dist > score ||
        dist > reach ** 2 ||
        (s.guard && dist > radius ** 2) ||
        ((!target.owner || !e.owner) && !hunt && dist > radius ** 2 && s.retaliation !== target.id)
      )
        continue
      const defended = defends(w, target)
      if (!defended && !(s.guard && target.owner)) continue
      const priority = dist + (defended ? 0 : 1e14)
      if (priority > score || (priority === score && best && target.id >= best.id)) continue
      const choice = choose(w, e, target, set)
      if (!choice || dist < choice.meta.minimum ** 2) continue
      const max =
        unit.speed && !s.deployed && (s.guard || hunt || pursue || !e.owner || !target.owner)
          ? hunt
            ? Infinity
            : Math.max(choice.range, radius)
          : (advance && !s.deployed) || pursuesSpy(w.rules, e, target)
            ? Math.max(choice.range, unit.sight * CELL)
            : choice.range
      if (dist > max * max) continue
      if (!canSee(w, e.owner, target, e, area)) continue
      score = priority
      best = target
    }
    if (!best) delete s.guard
    if (best) {
      haltForAttack(e)
      e.parts.order = { kind: 'attack', target: best.id }
      s.automatic = true
    }
  }
}
