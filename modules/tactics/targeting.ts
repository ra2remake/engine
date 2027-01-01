import { cover, groundRange, lineOfFire } from './fire-line.js'
import { onRail } from './base.js'
import { airbornePosition } from './trajectory.js'
import { sensorContact } from './detection.js'
import { movingCenter } from './travel.js'
import type { Row } from './observation.js'
import { refreshEstimate, reserveHit, targetWeight } from './estimate.js'
import { airborne } from './displacement.js'
import { routePoint } from './layers.js'
import { submerged, disguise, concealed, recognizesUniform, pursuesSpy } from './disguise.js'
import { canCharge, chargers, nearestBridge, passengerWeapon, tractorTarget } from './interaction.js'
import { exploredCell, personalSight } from './visibility.js'
import { Vicinity } from './spatial.js'
import { allied } from './model.js'
import type { GameWorld, Actor, ReadActor, ReadRules, Point } from './model.js'
import { CELL, distanceSquared, position, stage, stop, haltForAttack } from './model.js'
import {
  surface,
  airHeight,
  level,
  footprint,
  pointKey,
  building,
  house,
  gridFor,
  facilities,
  psychicSonar,
  center,
  nearActor,
  nearest,
  service,
  spec,
  tagged,
} from './base.js'
import type { Network } from './base.js'
import { navigate } from './harvest.js'

import { infantryPost } from './garrison.js'
import { bunkerOrigin, bunkerBonusAt } from './bunker.js'
import { rank, experienceLevel } from './veterancy.js'
export { rank } from './veterancy.js'
// Fallback for rules without cell counters and for non-cloaking divers.
export function detects(
  rules: ReadRules,
  viewer: ReadActor,
  victim: ReadActor,
  masked: boolean,
  online: boolean,
  squared: number,
) {
  const radius = detection(rules, viewer, victim, masked, online)
  return (!masked || radius > 0) && squared <= (radius * CELL) ** 2
}
function detection(
  rules: ReadRules,
  viewer: ReadActor,
  victim: ReadActor,
  masked = false,
  sensorOnline = true,
) {
  const sight = rules.units[viewer.type]!.sight
  if (masked)
    return tagged(rules, viewer.type, 'detect-disguise')
      ? sensorOnline
        ? (rules.strategy!.products[viewer.type]!.detectDisguiseRange ?? sight)
        : 0
      : 0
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
// Power is stable during acquisition and during the firing pass only.
// Outside those passes (commands, captures and impacts) read live power.
type Spotters = (() => Vicinity) & { grid?: (id: number) => Network }

export interface TargetingPolicy {
  preferAir: boolean
  combatSight: boolean
}

// In a skirmish, both sides can acquire an in-range enemy under shroud.
// A campaign player needs sight on first contact. In either mode the
// lock survives loss of ordinary vision, but not undetected stealth.
export function combatContact(
  w: GameWorld,
  e: Actor,
  target: Actor,
  area: Spotters,
  policy: TargetingPolicy,
  phase: 'scan' | 'track',
  force = false,
) {
  const match = w.rules.map.match!
  const throughShroud =
    policy.combatSight &&
    !!e.owner &&
    (phase === 'track' || !match.campaignSight || !!match.computerPlayers?.includes(e.owner))
  return canSee(w, e.owner, target, e, area, force, throughShroud)
}

export function canSee(
  w: GameWorld,
  owner: number,
  subject: ReadActor | Point,
  viewer?: ReadActor,
  area?: Spotters,
  force = false,
  throughShroud = false,
): boolean {
  const target = 'parts' in subject ? subject : undefined
  if (target?.parts.service?.leap || target?.parts.service?.mineRestUntil !== undefined) return false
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
    // Cell counters identify the spy to the house. Personal recognition
    // still belongs only to the dog or mind controller looking at it.
    if (
      w.rules.strategy?.timing &&
      sensorContact(w.rules, w.globals.economy!.detectors, owner, at, [], true)
    )
      return canSee(w, owner, at, viewer, area)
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
  if (throughShroud && target && !cover && !hidden && (!diving || !submerged(target, w.tick))) return true
  const grid = (id: number) => area?.grid?.(id) ?? gridFor(w, id)
  if (diving && owner && psychicSonar(w.rules, grid(owner), at)) return true
  // The attacking unit is its own spotter for most direct shots. In a
  // firefight this avoids scanning every temporary flash from every gun.
  if (viewer && owner && viewer.owner === owner && !hidden && !diving) {
    const p = center(w.rules, viewer)
    if (personalSight(w.rules, viewer, p, nearest(p, at, d))) return true
  }
  // An explored anchor already supplies ordinary vision unless an
  // enemy gap field can reach it. Check that one cell before building
  // a local spatial index or looking for another soldier's sight circle.
  // A possible jam still needs live power and the full footprint below.
  if (
    !hidden &&
    owner &&
    ((target && exploredCell(w.globals.economy!.exploration?.[owner], pointKey(w, at))) ||
      (w.rules.map.match!.fogOfWar === false &&
        w.rules.map.match!.explored &&
        !house(w, owner).shroudedAt))
  ) {
    const jammed = facilities(w).screens.some(
      (site) =>
        site.owner &&
        !allied(w.rules, owner, site.owner) &&
        distanceSquared(center(w.rules, site), at) <= (spec(w, site).gapRadius * CELL) ** 2,
    )
    if (!jammed) return true
  }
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
  if (
    owner &&
    target &&
    hidden &&
    w.rules.strategy?.timing &&
    (masked || tagged(w.rules, target.type, 'stealth') || target.parts.service?.cloak)
  ) {
    const observers = masked ? [] : (area?.().viewers(at) ?? w.roster())
    return (
      sensorContact(w.rules, w.globals.economy!.detectors, owner, at, observers, masked) &&
      canSee(w, owner, at, viewer, area)
    )
  }
  // A forced shot may target an apparent soldier in view. A tree carries
  // no selectable id and can only be shelled at its projected cell.
  const sees = (ally: ReadActor) => {
    if (ally.parts.missile || ally.parts.service?.mineRestUntil !== undefined) return false
    const p = center(w.rules, ally)
    const cell = nearest(p, at, d)
    if (target && hidden)
      return detects(
        w.rules,
        ally,
        target,
        masked,
        !tagged(w.rules, ally.type, 'radar') ||
          !!(ally.owner && (ally.parts.service?.disabledUntil ?? 0) <= w.tick && !grid(ally.owner).low),
        distanceSquared(p, cell),
      )
    return personalSight(w.rules, ally, p, cell)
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
  // Area Guard extends the search, never the observer's sight in
  // the native rules. A separate spotter or revealed map can supply it.
  if (!w.rules.strategy?.timing && viewer?.parts.service?.guard && !hidden) {
    const pos = center(w.rules, viewer)
    if (
      distanceSquared(pos, nearest(pos, at, d)) <=
      ((w.rules.units[viewer.type]!.sight + 2) * CELL) ** 2
    )
      return true
  }
  if (!owner) return false
  // Sensors mark contacts, they do not uncover unexplored cells. The
  // source of ordinary vision can be a different ally from the sonar.
  const located = () =>
    !hidden || masked || !w.rules.strategy?.timing || canSee(w, owner, at, viewer, area)
  // Direct ordinary vision was already checked before temporary reveals.
  if ((hidden || diving) && viewer && viewer.owner === owner && sees(viewer)) return located()
  const index = area?.()
  const viewers = index?.viewers(at, d.width, d.height) ?? w.roster()
  for (const ally of viewers) if (allied(w.rules, ally.owner, owner) && sees(ally)) return located()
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
  for (const e of index?.launchers ?? w.roster())
    if (
      e.owner &&
      tagged(w.rules, e.type, 'superweapon') &&
      touches(position(e), spec(w, e).width, spec(w, e).height)
    )
      return true
  if (!explored && house(w, owner).revealUntil <= w.tick) {
    let satellite = false
    for (const ally of index?.satellites ?? w.roster())
      if (
        ally.owner === owner &&
        tagged(w.rules, ally.type, 'satellite') &&
        grid(ally.owner).providers.has('satellite')
      ) {
        satellite = true
        break
      }
    if (!satellite) return false
  }
  // A building can straddle a gap field. Use the same visible footprint
  // as the observer, including the intersection of multiple gap fields.
  let cells: Point[] | undefined
  for (const screen of index?.screens ?? w.roster()) {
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
    if (distanceSquared(origin, nearest(origin, at, d)) > radius || grid(screen.owner).low) continue
    if (!cells) {
      const all =
        (match.fogOfWar === false && match.explored && !house(w, owner).shroudedAt) ||
        house(w, owner).revealUntil > w.tick ||
        grid(owner).providers.has('satellite')
      cells = [...footprint(at, d)].filter((p) => all || exploredCell(memory, pointKey(w, p)))
    }
    cells = cells.filter((p) => distanceSquared(p, origin) > radius)
    if (!cells.length) return false
  }
  return true
}

function water(rules: ReadRules, p: Point) {
  const cell = p.under
    ? rules.map.match?.underDeck?.[p.y * rules.map.width + p.x]?.[0]
    : rules.map.tiles[p.y]?.[p.x]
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
    range: groundRange(surface(w), center(w.rules, e), at, effectiveRange(set, weapon.range), meta),
    air: false,
    load: set,
    shooters: 1,
  }
}

// A fresh chassis can ask for the same weapon slots during acquisition,
// movement and firing. Never cache the target, range or ability to fire.
// Crew, rank, deployment, staged weapons and charged coils are live.
const standardWeapons = new WeakMap<ReadRules, Map<string, Loadout | null>>()
function armament(w: GameWorld, e: Actor): Loadout | null {
  const s = service(e),
    { weapon } = e.parts
  if (!s.xp && !weapon.heat && !weapon.spool && !s.deployed && !s.passengers.length) {
    let types = standardWeapons.get(w.rules)
    if (!types && Object.isFrozen(w.rules)) standardWeapons.set(w.rules, (types = new Map()))
    const known = types?.get(e.type)
    if (known !== undefined) return known
    if (types && !tagged(w.rules, e.type, 'overpowerable')) {
      const result = equipped(w, e)
      types.set(e.type, result && Object.freeze(result))
      return result
    }
  }
  return equipped(w, e)
}

// Select a slot before applying its rank variant. Promotion must never
// replace a deployed weapon with an unrelated primary or reset a heat stage.
function equipped(w: GameWorld, e: Actor): Loadout | null {
  return loadout(
    w.rules,
    e.type,
    service(e),
    rank(w.rules, e),
    e.parts.weapon.spool?.stage ?? stage(w.rules.units[e.type]!, e.parts.weapon.heat),
    tagged(w.rules, e.type, 'overpowerable') && !!spec(w, e).secondary && coilCharged(w, e),
    !service(e).bunker || w.tick >= bunkerBonusAt(service(e).bunker!),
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
  linked = true,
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
  for (const [seat, passenger] of s.passengers.entries()) {
    const id = passenger.type,
      card = cfg.products[id]!,
      base = rules.units[id]!
    const grade = experienceLevel(rules, id, passenger)
    const special = grade === 2
    const step = bunker ? heat : 0
    const slot = occupied ? undefined : card.openTransportWeapon
    // Retail RA2 assigns AlliedOccupyW/SovietOccupyW to the building.
    // YR moved this selection to the individual occupier and added a
    // fixed range. One RA2 site (CAMSC09) defines only the primary gun.
    const emplacement =
      troops && card.occupySlot !== undefined && ((card.occupySlot === 1 && secondary) || primary)
    const main =
      (troops && ((special && card.eliteOccupy) || card.occupy)) ||
      emplacement ||
      (slot === 1 && ((special && card.eliteSecondary) || card.alternate || card.secondary)) ||
      (special && (card.eliteStages[step] || card.elite)) ||
      base.weapons[step]
    const permits = (name: string) => occupied || cfg.weapons[name]?.fireInTransport !== false
    if (!main || !permits(main)) continue
    const alt =
      troops || slot !== undefined || card.alternate
        ? ''
        : (special && card.eliteSecondary) || card.secondary
    const side = permits(alt) ? alt : ''
    guns.push({
      primary: main,
      secondary: side,
      antiAir: (special && card.eliteAntiAir[step]) || card.antiAir[step] || side,
      demolition: occupied || slot !== undefined ? '' : card.demolition,
      type: id,
      level: grade,
      seat: occupied ? guns.length : seat,
      damage: troops ? cfg.occupyDamage : bunker ? (linked ? cfg.bunkerDamage : 100) : cfg.openDamage,
      interval: troops ? cfg.occupyRof : bunker && linked ? cfg.bunkerRof : 100,
      fixed: troops ? cfg.occupyRange * CELL : 0,
      bonus:
        (troops
          ? cfg.occupyRange
            ? Math.floor((Math.max(d.width, d.height) - 1) / 2)
            : emplacement
              ? 0
              : 2
          : bunker
            ? linked
              ? cfg.bunkerRange
              : 0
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
// 0x707e60. Area Guard doubles the configured radius, falling back to
// the longer of both weapon slots (even if one is a virtual scanner).
// A deployed alternate is not in the current firing loadout.
function patrolRadius(w: GameWorld, e: Actor, set: Loadout) {
  const d = spec(w, e)
  const range = d.guardRange
    ? d.guardRange * CELL
    : Math.max(
        maximumRange(w, set),
        (d.scannerRange ?? 0) * CELL,
        d.alternate ? w.rules.weapons[d.alternate]!.range : 0,
      )
  return Math.min(16 * CELL, range * 2)
}
export function weaponChoice(w: GameWorld, e: Actor, victim: Actor) {
  return choose(w, e, victim, armament(w, e))
}
// A 12-cell Patriot reaches ten full cells horizontally at a height
// of 1500 leptons. Use this same limit for acquisition, closing and
// firing. Preserve the horizontal guard radius as a separate limit.
function antiAirRange(w: GameWorld, e: Actor, target: Actor, range: number) {
  const s = service(target),
    d = spec(w, target)
  if (
    !w.rules.strategy!.timing ||
    !(s.lift?.course || target.parts.missile || d.fixedWing || d.jumpjet || s.droppingUntil)
  )
    return range
  const from = position(e),
    to = position(target)
  const altitude =
    (level(w.rules, to) - level(w.rules, from)) * 104 +
    airHeight(w, target) -
    (airborne(w, e) ? airHeight(w, e) : (service(e).hover?.height ?? 0))
  const radius = range ** 2 - (100 * altitude) ** 2
  return radius >= 0 ? Math.floor(Math.sqrt(radius)) : -1
}

// Off-map flights, carrier wings and discs have a continuous horizontal
// coordinate independent of their reserved cell.
export function targetDistanceSquared(w: GameWorld, from: Point, target: ReadActor, aim: Point) {
  const s = target.parts.service
  const course = target.parts.missile
    ? airbornePosition(target, w)
    : (s?.sortie?.course ?? s?.wing?.course ?? s?.flight?.fighter ?? s?.flight?.disc ?? s?.lift?.course)
  if (!course) return distanceSquared(from, aim)
  return ((from.x * 256 - course.x) ** 2 + (from.y * 256 - course.y) ** 2) * 10000
}

function choose(w: GameWorld, e: Actor, victim: Actor, set: Loadout | null) {
  if (!set?.crew) return chooseGun(w, e, victim, set)
  const crew = set.crew
  const start = (service(e).gunner ?? 0) % crew.length
  const p = center(w.rules, e),
    dist = targetDistanceSquared(w, p, victim, nearActor(w, p, victim))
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
// A raised road screens direct fire between the upper and lower routes.
// Keep the approaches at ground level connected to the road beneath it.
function throughDeck(rules: ReadRules, from: Point, to: Point, shooterAir: boolean, targetAir: boolean) {
  if (from.under === to.under) return false
  const low = from.under ? from : to
  const high = from.under ? to : from
  return (from.under ? targetAir : shooterAir) || level(rules, high) > level(rules, low) + 1
}
function chooseGun(w: GameWorld, e: Actor, victim: Actor, set: Loadout | null) {
  if (onRail(w, victim)) return null
  if (set && set.type === e.type && set.secondary && canCharge(w.rules, e, victim)) {
    const id = set.secondary,
      weapon = w.rules.weapons[id]!,
      meta = w.rules.strategy!.weapons[id]!
    return { id, weapon, meta, range: weapon.range, air: false, load: set, shooters: 1 }
  }
  const beam = service(victim).lift
  const holding = beam?.source === e.id && beam.course?.released === undefined
  const gun = resolveGun(surface(w), e.type, victim, position(victim), set, {
    borrowed: e.parts.control.controller !== null,
    air: !holding && airborne(w, victim),
    surfaced: tagged(w.rules, victim.type, 'dive')
      ? !submerged(victim, w.tick)
      : (w.rules.strategy!.timing && tagged(w.rules, victim.type, 'submerged')) ||
        victim.parts.weapon.readyAt > w.tick,
    bomb: !!service(victim).bomb,
    c4: !!service(victim).c4,
    infected: !!service(victim).infected,
    erasing: !!service(victim).erasers,
    controlled:
      !!service(victim).sale ||
      victim.parts.control.controller !== null ||
      !!victim.parts.control.links.length,
  })
  if (
    gun?.weapon.mode === 'damage' &&
    (position(e).under || position(victim).under) &&
    throughDeck(surface(w), position(e), position(victim), airborne(w, e), gun.air)
  )
    return null
  if (gun?.air) {
    gun.range = antiAirRange(w, e, victim, gun.range)
    if (gun.range < 0) return null
  } else if (gun?.meta.subjectToElevation) {
    gun.range = groundRange(surface(w), position(e), position(victim), gun.range, gun.meta)
  }
  return gun
}

function projectedDistance(rules: ReadRules, unit: Row, at: Point) {
  const d = rules.strategy!.products[unit.type]!
  return distanceSquared(
    { x: unit.x + Math.floor(d.width / 2), y: unit.y + Math.floor(d.height / 2) },
    at,
  )
}
export function canReachGround(rules: ReadRules, unit: Row, at: Point) {
  const m = unit.combat,
    own = unit.own
  if (!m || !own || m.lifted || m.phasing || m.leaping) return false
  const set = loadout(
    rules,
    unit.type,
    { deployed: m.deployed, passengers: own.status?.crew ?? [] },
    m.rank,
    own.stage,
    false,
  )
  if (!set) return false
  const dist = projectedDistance(rules, unit, at)
  return (set.crew ?? [set]).some((gun) =>
    [gun.primary, gun.secondary].some((id) => {
      if (!id) return false
      const meta = rules.strategy!.weapons[id]!,
        weapon = rules.weapons[id]!
      return (
        meta.ground &&
        weapon.mode === 'damage' &&
        dist >= meta.minimum ** 2 &&
        dist <= groundRange(rules, unit, at, effectiveRange(gun, weapon.range), meta) ** 2 &&
        lineOfFire(rules, unit, at, meta) !== 'blocked'
      )
    }),
  )
}
// UI callers supply only their seat's projected information. Do not look up
// the actual identity, orders or cargo of an enemy contact for a cursor.
export function canTarget(rules: ReadRules, unit: Row, victim: Row, force = false, inRange = false) {
  const own = unit.own,
    m = unit.combat,
    v = victim.combat
  if (!own || !m || unit.id === victim.id || m.lifted || m.phasing || m.leaping || v?.leaping)
    return false
  if (
    tagged(rules, unit.type, 'airport-bound') &&
    rules.strategy!.products[unit.type]!.ammo &&
    own.status?.ammo === 0
  )
    return false
  if (
    v?.missile?.progress === 0 &&
    rules.strategy?.weapons[v.missile.weapon]?.flight?.course?.initialPitch !== undefined
  )
    return false
  const charge = canCharge(rules, unit, victim)
  if (charge && !inRange) return true
  const state = { deployed: m.deployed, passengers: own.status?.crew ?? [] }
  const set = loadout(rules, unit.type, state, m.rank, own.stage, false)
  if (!set) return false
  const air = !!v?.lifted
    ? m.tractor?.target !== victim.id
    : !!v?.landing || (rules.units[victim.type]!.movement === 'air' && !v?.parked)
  const screened =
    (unit.under || victim.under) &&
    throughDeck(
      rules,
      unit,
      victim,
      !!m.landing || (rules.units[unit.type]!.movement === 'air' && !m.parked),
      air,
    )
  const aim = inRange ? nearest(unit, victim, rules.strategy!.products[victim.type]!) : victim
  const dist = inRange ? projectedDistance(rules, unit, aim) : 0
  if (charge && set.secondary) return dist <= rules.weapons[set.secondary]!.range ** 2
  const dz =
    inRange && air && rules.strategy!.timing
      ? 100 * ((level(rules, victim) - level(rules, unit)) * 104 + (v?.altitude ?? 0) - (m.altitude ?? 0))
      : 0
  const permits = (gun: Loadout) => {
    const choice = resolveGun(rules, unit.type, victim, victim, gun, {
      borrowed: !!m.controlled,
      air,
      surfaced: !rules.units[victim.type]!.tags.includes('submerged') || !!v?.surfaced,
      bomb: !!victim.combat?.bomb,
      c4: !!victim.combat?.c4,
      infected: !!v?.attached,
      erasing: !!v?.erasing,
      controlled: !!v?.construction?.reverse || !!v?.controlled || !!victim.own?.controllers,
    })
    return (
      !!choice &&
      !(screened && choice.weapon.mode === 'damage') &&
      (!inRange ||
        (dist >= choice.meta.minimum ** 2 &&
          (air
            ? dist + dz * dz <= choice.range ** 2
            : dist <= groundRange(rules, unit, aim, choice.range, choice.meta) ** 2 &&
              lineOfFire(rules, unit, aim, choice.meta) !== 'blocked'))) &&
      !(
        choice.weapon.mode === 'control' &&
        (unit.owner === victim.owner || (!force && allied(rules, unit.owner, victim.owner)))
      )
    )
  }
  return set.crew ? set.crew.some(permits) : permits(set)
}
interface TargetState {
  infected: boolean
  erasing: boolean
  borrowed: boolean
  air: boolean
  surfaced: boolean
  bomb: boolean
  c4: boolean
  controlled: boolean
}
function resolveGun(
  rules: ReadRules,
  type: string,
  victim: { type: string; owner: number },
  at: Point,
  set: Loadout | null,
  { borrowed, air, surfaced, bomb, c4, controlled, erasing, infected }: TargetState,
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
    if (meta.electricAssault) continue
    if (meta.effect === 'tractor' && !tractorTarget(rules, victim.type)) continue
    if (erasing && meta.effect !== 'erase') continue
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
        !(rules.strategy!.timing
          ? def.tags.includes('drainable')
          : target.power > 0 ||
            def.tags.includes('refinery') ||
            (target.group === 'defense' && !def.tags.includes('superweapon') && def.weapons.length)))
    )
      continue
    if ((c4 || def.tags.includes('c4-proof')) && id === d.demolition) continue
    if (
      (meta.effect === 'infest' || meta.effect === 'squid') &&
      (def.tags.includes('parasite-immune') || infected)
    )
      continue
    if (meta.effect === 'squid' && target.group !== 'naval') continue
    if (meta.effect === 'bomb' && (bomb || (rules.strategy!.timing && !def.tags.includes('bombable'))))
      continue
    if (hut && id !== set.demolition && meta.effect !== 'bomb') continue
    const verses = hut || (demolition && building(target)) ? 100 : (weapon.verses[def.armor] ?? 0)
    if (!verses) continue
    const override =
      meta.effect === 'psi-building' && building(target) && !def.tags.includes('psi-immune')
    if (
      weapon.mode === 'control' &&
      ((def.immune && !override) || controlled || !victim.owner || borrowed)
    )
      continue
    const special = meta.effect === 'airstrike' || meta.effect === 'squid' || meta.effect === 'drain'
    // A usable primary takes precedence even when the secondary could
    // deliver higher DPS. Dedicated interaction weapons retain their rules.
    if (rules.strategy!.timing && result && !special && !demolition) continue
    const value =
      weapon.mode === 'control' || special ? 1e12 : (weapon.damage * verses * meta.burst) / weapon.rof
    if (value <= score) continue
    score = value
    const range = effectiveRange(set, weapon.range)
    result = { id, weapon, meta, range, air, load: set, shooters: 1 }
  }
  return result
}

// An uncontested Guard scan stays idle at 1% Verses. It engages at 2%,
// even with no prior damage or orders (including a preloaded IFV).
function automaticTarget(
  w: GameWorld,
  e: Actor,
  target: Actor,
  choice: NonNullable<ReturnType<typeof choose>>,
) {
  if (!choice.air && (choice.meta.subjectToCliffs || choice.meta.subjectToWalls)) {
    const from = center(w.rules, e)
    if (cover(w, from, nearActor(w, from, target), choice) === 'blocked') return false
  }
  if (!w.rules.strategy?.timing || !['damage', 'virus', 'airstrike'].includes(choice.meta.effect))
    return true
  // An infantry scan against vehicles first checks the *primary*
  // against medium and wood, even when a different weapon will fire.
  // TRexInfWH fails both checks. Enabling either lets the secondary
  // engage heavy armour. This filter does not apply to direct orders.
  if (
    spec(w, e).group === 'infantry' &&
    spec(w, target).group === 'vehicle' &&
    service(e).retaliation !== target.id
  ) {
    const primary = w.rules.weapons[choice.load.primary]?.verses
    if (primary && !primary.medium && !primary.wood) return false
  }
  const armor = w.rules.units[target.type]!.armor
  return (choice.weapon.verses[armor] ?? 0) > 1
}

// Ordinary guard fire ignores economic targets and empty civilian
// buildings. A staffed firing position is an active defence.
function defends(w: GameWorld, target: Actor, attacker?: Actor) {
  const d = spec(w, target)
  return (
    !building(d) ||
    (!!attacker &&
      !!w.rules.strategy!.timing &&
      tagged(w.rules, attacker.type, 'saboteur') &&
      !!target.owner) ||
    (d.group === 'defense' &&
      !tagged(w.rules, target.type, 'wall') &&
      !!(w.rules.units[target.type]!.weapons.length || d.secondary)) ||
    (service(target).passengers.length > 0 &&
      (tagged(w.rules, target.type, 'garrison') || tagged(w.rules, target.type, 'open')))
  )
}
function watchesAir(w: GameWorld, set: Loadout): boolean {
  if (set.crew) return set.crew.some((load) => watchesAir(w, load))
  const weapons = w.rules.strategy!.weapons
  return !!(weapons[set.primary]?.air || weapons[set.antiAir]?.air)
}

// Keep the first eligible ID within each domain while moving. An air
// contact outside actual firing range must never suppress a ground shot.
export function opportunityTarget(
  w: GameWorld,
  e: Actor,
  area: () => Vicinity,
  policy: TargetingPolicy,
  set = armament(w, e),
  scanRange?: number,
  at = position(e),
  airOnly = false,
) {
  if (!set) return
  const { preferAir } = policy
  const watch = preferAir && watchesAir(w, set)
  const range = scanRange ?? maximumRange(w, set)
  const eligible = (enemy: Actor) => {
    if (!engages(w, e, enemy) || allied(w.rules, e.owner, enemy.owner) || !defends(w, enemy)) return false
    const dist = preferAir
      ? targetDistanceSquared(w, at, enemy, nearActor(w, at, enemy))
      : distanceSquared(at, nearActor(w, at, enemy))
    if (dist > range ** 2) return false
    const choice = choose(w, e, enemy, set)
    return (
      choice &&
      (!airOnly || choice.air) &&
      (!preferAir || dist >= choice.meta.minimum ** 2) &&
      automaticTarget(w, e, enemy, choice) &&
      choice.meta.effect !== 'tractor' &&
      !(choice.meta.effect === 'drain' && service(e).flight?.disc?.arrived) &&
      dist <= choice.range ** 2 &&
      combatContact(w, e, enemy, area, policy, 'scan')
    )
  }
  // Keep a valid contact during a turret pivot without rebuilding the
  // sorted vicinity every tick. Riders track their own contacts separately.
  const last = scanRange === undefined && service(e).lastTarget
  const previous = last && w.get(last)
  let ground: Actor | undefined
  if (previous && eligible(previous)) {
    if (!watch || airborne(w, previous)) return previous
    ground = previous
  }
  for (const enemy of area().ordered(at, Math.ceil(range / CELL))) {
    if ((airOnly || ground) && !airborne(w, enemy)) continue
    if (!eligible(enemy)) continue
    if (!watch || airborne(w, enemy)) return enemy
    ground = enemy
  }
  return ground
}

function coilCharged(w: GameWorld, e: Actor) {
  const n = chargers(w.rules, w.roster(), e, w.tick)
  // 0x44015B. Two troopers bypass a power outage. The stronger
  // secondary requires three in that case, or one with normal supply.
  return n >= 3 || (n >= 1 && !gridFor(w, e.owner).low)
}

// 0x4D4FCB checks the eight neighbouring cells, independent of the
// weapon's range. An explicit charge order can walk toward a tower.
function adjacentCoil(w: GameWorld, e: Actor, area: () => Vicinity) {
  const p = position(e)
  let best: Actor | undefined,
    score = 8
  for (const building of area().near(p, 1)) {
    if (building.owner !== e.owner || !canCharge(w.rules, e, building)) continue
    const b = service(building)
    if (b.sale || (b.buildUntil ?? 0) > w.tick) continue
    const q = nearActor(w, p, building),
      dx = q.x - p.x,
      dy = q.y - p.y
    if (Math.max(Math.abs(dx), Math.abs(dy)) !== 1) continue
    const dir = [7, 0, 1, 6, 8, 2, 5, 4, 3][(dy + 1) * 3 + dx + 1]!
    if (dir < score) {
      best = building
      score = dir
    }
  }
  return best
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
// OpenTopped infantry keep scanning while their transport moves. At first
// contact they use their own unmodified scan range, then the extra range
// applies to a target already acquired. The vehicle has a separate trigger.
export function mountedGuns(w: GameWorld, e: Actor, area: () => Vicinity, policy: TargetingPolicy) {
  const { preferAir } = policy
  const s = service(e),
    order = e.parts.order
  if (
    !w.rules.strategy?.timing ||
    !s.passengers.length ||
    !tagged(w.rules, e.type, 'open') ||
    building(spec(w, e))
  )
    return
  const crew = armament(w, e)?.crew
  if (!crew) return
  const commanded = order.kind === 'attack' ? w.get(order.target) : undefined
  const at = movingCenter(w, e)
  return crew.map((load) => {
    if (load.seat < 0) {
      let target = commanded
      if (
        order.kind === 'move' &&
        s.scanAfter <= w.tick &&
        tagged(w.rules, e.type, 'opportunity') &&
        !tagged(w.rules, e.type, 'manual-fire')
      ) {
        target = opportunityTarget(w, e, area, policy, load, undefined, at)
        s.scanAfter = w.tick + (target ? 1 : 6)
      }
      return { load, target, choice: target && chooseGun(w, e, target, load) }
    }
    const rider = s.passengers[load.seat]!
    const state = (rider.gun ??= { readyAt: 0, fireAt: null, burst: 0, heat: 0, lastTarget: 0 })
    const distance = (v: Actor) =>
      preferAir
        ? targetDistanceSquared(w, at, v, nearActor(w, at, v))
        : distanceSquared(at, nearActor(w, at, v))
    const scan = maximumRange(w, load) - load.bonus
    const valid = (v: Actor, manual = false) => {
      const gun = chooseGun(w, e, v, load)
      if (
        !manual &&
        (state.captive || gun?.meta.centered || w.rules.units[rider.type]!.tags.includes('manual-fire'))
      )
        return
      if (
        !gun ||
        !attackAllowed(w, e, v) ||
        distance(v) > gun.range ** 2 ||
        distance(v) < gun.meta.minimum ** 2
      )
        return
      if (
        !manual &&
        (!automaticTarget(w, e, v, gun) || (state.lastTarget !== v.id && distance(v) > scan ** 2))
      )
        return
      return gun
    }
    let target = commanded
    let choice = target && valid(target, !s.automatic)
    // A ground order steers the transport. Each occupant can still
    // cover it independently. Honour force-fire and finish a salvo.
    const watch =
      preferAir && !choice?.air && !(order.kind === 'attack' && order.force) && watchesAir(w, load)
    if ((!choice || watch) && !s.sleeping) {
      const last = state.lastTarget ? w.get(state.lastTarget) : undefined
      if (
        last &&
        (!choice || airborne(w, last)) &&
        engages(w, e, last) &&
        combatContact(w, e, last, area, policy, 'track')
      ) {
        const previous = valid(last)
        if (previous) {
          target = last
          choice = previous
        }
      }
      const switchToAir = watch && !choice?.air && !state.burst && state.fireAt === null
      if ((!choice || switchToAir) && w.tick >= (state.scanAt ?? 0)) {
        state.scanAt = w.tick + 5
        const contact = opportunityTarget(w, e, area, policy, load, scan, at, !!choice)
        const gun = contact && valid(contact)
        if (gun || !choice) {
          target = contact
          choice = gun
        }
      }
    }
    if (!choice) {
      state.fireAt = null
      state.burst = state.lastTarget = 0
    }
    return { load, target, choice, distance: target ? distance(target) : undefined }
  })
}

// Autonomous scans and opportunity fire still exclude every ally.
export function attackAllowed(w: GameWorld, e: Actor, target: Actor) {
  const order = e.parts.order
  return (
    target.id !== e.id &&
    !target.parts.service?.leap &&
    target.parts.service?.mineRestUntil === undefined &&
    (!allied(w.rules, e.owner, target.owner) ||
      service(e).chaosUntil > w.tick ||
      canCharge(w.rules, e, target) ||
      rescueGrapple(w, e, target) ||
      (order.kind === 'attack' && order.target === target.id && order.force === true))
  )
}
export function operational(
  w: GameWorld,
  e: Actor,
  currentGrid: (owner: number) => Network,
  d = spec(w, e),
  unit = w.rules.units[e.type]!,
) {
  const s = service(e)
  if (
    (d.needsEngineer && !s.commissioned) ||
    (s.sortie && (!s.sortie.caller || s.sortie.returning)) ||
    (s.factory && unit.tags.includes('worker')) ||
    s.frozenUntil > w.tick ||
    s.leap ||
    s.lift ||
    (s.buildUntil ?? 0) > w.tick ||
    (s.takeoff?.end ?? 0) > w.tick
  )
    return false
  if (!e.owner) return stance(w, e) !== 'passive' && s.disabledUntil <= w.tick && (!d.ammo || s.ammo > 0)
  if (s.disabledUntil > w.tick || (d.ammo && s.ammo <= 0)) return false
  // Ordinary weapons do not need the house network. Defer the combat
  // phase's survey until a unit with a power dependency actually fires.
  const robot = unit.tags.includes('robot')
  if (!robot && !d.powered) return true
  const grid = currentGrid(e.owner)
  if (robot && (!grid.providers.has('robot-control') || grid.low)) return false
  return (
    !grid.low ||
    (tagged(w.rules, e.type, 'overpowerable') && chargers(w.rules, w.roster(), e, w.tick) >= 2)
  )
}

// Area Guard has already issued a move to a firing cell. When
// a different unit kills or infests the prey first, finish that
// route, still checking obstructions and reserving each step. A ramp
// detour may also step out of sight. Finish the already known approach
// without following the unseen target to its new location.
export function finishApproach(w: GameWorld, e: Actor) {
  const s = service(e)
  const last = s.route.at(-1)
  if (
    !w.rules.strategy?.timing ||
    (!(s.automatic && s.guard) && !s.goal.endsWith(':fire')) ||
    s.plan ||
    last === undefined ||
    s.blocked >= 4 ||
    !spec(w, e).driveSteps
  )
    return false
  const { width, height } = w.rules.map
  e.parts.order = { kind: 'move', destination: routePoint(width, height, last) }
  s.goal = last + ':0'
  s.automatic = false
  e.parts.weapon.fireAt = null
  return true
}

export function acquire(w: GameWorld, grids: Map<number, Network>, policy: TargetingPolicy) {
  const { preferAir } = policy
  const currentGrid = (owner: number) => grids.get(owner)!
  const roster = w.roster()
  const { profiles } = facilities(w)
  const contestants: Actor[] = []
  const active: typeof profiles = []
  const owners = new Set<number>()
  for (let i = 0; i < roster.length; i++) {
    const e = roster[i]!
    if (e.parts.service?.estimatedHp !== undefined) refreshEstimate(e, w.tick)
    if (e.owner) owners.add(e.owner)
    if (e.owner || defends(w, e)) {
      contestants.push(e)
      active.push(profiles[i]!)
    }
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
  // Production and assignments can change the network after the initial
  // operations survey. Cache only the fresh sight checks in this pass.
  const networks: Network[] = []
  const area = Object.assign(() => (index ??= new Vicinity(w.rules, contestants, active)), {
    grid: (owner: number) => (networks[owner] ??= gridFor(w, owner, facilities(w).combatPower)),
  })
  // Many guards in one base scan exactly the same sectors. Ownership
  // cannot change during this pass. Keep candidate order and check all
  // individual retaliation, visibility, damage and range rules below.
  const hostile = new WeakMap<readonly Actor[], { owner: number; actors: Actor[] }>()
  function opponentsIn(list: readonly Actor[], owner: number) {
    const saved = hostile.get(list)
    if (saved?.owner === owner) return saved.actors
    const actors = list.filter((target) => !allied(w.rules, owner, target.owner))
    hostile.set(list, { owner, actors })
    return actors
  }
  for (let i = 0; i < contestants.length; i++) {
    const e = contestants[i]!,
      guard = active[i]!
    const s = service(e),
      unit = guard.unit,
      order = e.parts.order
    if (!s.mission && e.parts.weapon.fireAt === null) {
      // A move that cannot clear a guard or cancel a pending shot
      // reaches the no-scanning branch without any other state change.
      if (order.kind === 'move' && s.guard === undefined) continue
      if (order.kind === 'idle') {
        if (guard.unarmed && !s.passengers.length && s.guard === undefined) continue
        if (s.scanAfter > w.tick && guard.periodic && (s.guard !== undefined || !guard.areaGuard))
          continue
      }
    }
    const d = guard.product,
      advance = s.mission?.kind === 'advance' ? s.mission : null
    if (!operational(w, e, currentGrid, d, unit)) {
      e.parts.weapon.fireAt = null
      continue
    }
    if (s.deployment && w.tick < s.deployment.ready) continue
    if (s.walk?.shift || s.yielding || s.sleeping || (s.parked && !d.jumpjet) || order.kind === 'bombard')
      continue
    let trackingGround = false
    if (order.kind === 'attack') {
      const target = w.get(order.target)
      if (
        target &&
        s.blocked < 4 &&
        (!s.automatic ||
          canCharge(w.rules, e, target) ||
          ((s.guard || defends(w, target, e)) && engages(w, e, target))) &&
        attackAllowed(w, e, target) &&
        weaponChoice(w, e, target) &&
        combatContact(w, e, target, area, policy, 'track', order.force)
      ) {
        // Reconsider a *guard* contact without interrupting an explicit
        // order, a wind-up or an in-flight burst. Retain the current
        // contact and its mission timers if no air target can be hit.
        if (
          !preferAir ||
          !s.automatic ||
          order.force ||
          s.burst ||
          e.parts.weapon.fireAt !== null ||
          (w.tick + e.id) % 5 ||
          airborne(w, target)
        )
          continue
        trackingGround = true
      } else {
        if ((!target || service(target).infected || s.goal.endsWith(':fire')) && finishApproach(w, e))
          continue
        stop(e)
        s.blocked = 0
      }
    }
    if (s.wing || s.sortie) continue
    if (advance && e.parts.order.kind === 'idle') navigate(e, advance.target)
    if (
      // A manual launcher still needs an explicit order after taking damage.
      guard.manual ||
      (guard.unarmed && !s.passengers.length)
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
    // 0x51cd5a and 0x738b96 choose the idle mission when a unit
    // leaves a player order. An explicit map Guard is preserved.
    if (
      s.guard === undefined &&
      !s.plan &&
      !advance &&
      e.owner &&
      e.parts.order.kind === 'idle' &&
      w.rules.strategy!.timing &&
      guard.areaGuard
    )
      s.guard = true
    // A Guard next to an eligible coil checks immediately, before the
    // first general scan. A hostile already in reach takes precedence.
    const coil =
      guard.charger && !advance && !s.plan && s.chaosUntil <= w.tick
        ? adjacentCoil(w, e, area)
        : undefined
    if (!trackingGround && s.scanAfter > w.tick && !coil) continue
    const areaGuard = s.guard && w.rules.strategy?.timing?.areaGuardRate
    const post = s.passengers.length && infantryPost(w.rules, e.type)
    const guardRate =
      areaGuard ||
      ((s.bunker || post) && w.rules.strategy?.timing?.guardRate) ||
      (d.turretRate && unit.tags.includes('antiair') && w.rules.strategy?.timing?.guardRate)
    if (!trackingGround)
      s.scanAfter = w.tick + (guardRate ? guardRate + w.random.below('weapon:air-watch', 3) : 5)
    // BuildingClass keeps scanning while Guard waits for its own
    // mission timer. A scan on the guard tick is consumed next time.
    const watch =
      guardRate && !s.bunker && !areaGuard && building(d) && w.rules.strategy?.timing?.guardAARate
    if (watch && !trackingGround) {
      let pulse = s.guardAt ?? w.tick
      if (pulse < w.tick - 2 * guardRate) pulse = w.tick
      while (pulse <= w.tick) pulse += watch + w.random.below('guard:mission', 3)
      s.guardAt = pulse
    }
    if (
      e.owner &&
      !opponents.has(e.owner) &&
      !guard.charger &&
      !s.retaliation &&
      !w.rules.map.match!.playersAttackNeutral &&
      s.chaosUntil <= w.tick
    ) {
      if (s.guard && (!areaGuard || s.plan)) delete s.guard
      continue
    }
    let set = armament(w, e)
    if (set?.crew && w.rules.strategy?.timing && !building(d)) {
      // Occupants do their own scanning. Loading does not give the
      // chassis a new anti-air domain or a passenger's weapon range.
      const chassis = set.crew.find((load) => load.seat < 0)
      set = chassis ?? null
    }
    if (!set) {
      if (!trackingGround) delete s.guard
      continue
    }
    const watchAir = preferAir && watchesAir(w, set)
    if (trackingGround && !watchAir) continue
    const p = center(w.rules, e)
    const behavior = stance(w, e)
    const driver = s.bunker ? s.passengers[0]?.type : undefined
    const tank = driver ? w.rules.strategy!.products[driver] : undefined
    const tankOrigin = s.bunker ? bunkerOrigin(w, e) : undefined
    // BunkerWeaponRangeBonus affects CanFire, but does not add
    // cells to a driver's scan. The AA gun can set the larger ring.
    const tankScan = tank ? tank.guardRange || Math.floor((maximumRange(w, set) - set.bonus) / CELL) : 0
    const hunt = behavior === 'hunt' && !!unit.speed
    // CanApproachTarget limits autonomous pursuit. Explicit attacks
    // and player Area Guard are exceptions (0x4d579e).
    const hold = unit.tags.includes('hold-position') && !hunt && !(e.owner && (s.guard || advance))
    const pursue = !hold && (behavior === 'pursue' || behavior === 'sight')
    const patrol =
      s.guard || !e.owner || pursue || s.retaliation || w.rules.map.match!.playersAttackNeutral
    const radius = areaGuard ? patrolRadius(w, e, set) : (unit.sight + (s.guard ? 2 : 0)) * CELL
    // The default Guard scan stays at the flat weapon range even on high
    // ground. A longer explicit GuardRange can see into the bonus ring.
    const scanLimit = areaGuard
      ? radius
      : !patrol && !hunt && !advance && d.guardRange
        ? d.guardRange * CELL
        : undefined
    const anticipate = tank?.guardRange
      ? Math.min(
          tank.guardRange * CELL,
          maximumRange(w, set) + (set.bonus ? 0 : w.rules.strategy!.bunkerRange * CELL),
        )
      : 0
    const reach = hunt
      ? Infinity
      : patrol
        ? Math.max(radius, maximumRange(w, set))
        : Math.min(
            (unit.sight + 15) * CELL,
            Math.max(
              maximumRange(w, set) + (d.guardRange && w.rules.map.levels ? 2 * CELL : 0),
              anticipate,
              (advance || (unit.speed && recognizesUniform(w.rules, e))) && !s.deployed
                ? unit.sight * CELL
                : 0,
            ),
          )
    let best: Actor | null = null,
      bestAir = false,
      score = Infinity,
      reservation = ''
    const nearby = hunt ? contestants : area().near(p, Math.floor(reach / CELL))
    const filter = nearby.length >= 64 && s.chaosUntil <= w.tick
    for (const target of filter ? opponentsIn(nearby, e.owner) : nearby) {
      if (
        e.id === target.id ||
        (!filter && allied(w.rules, e.owner, target.owner) && s.chaosUntil <= w.tick) ||
        !engages(w, e, target)
      )
        continue
      const air = watchAir && airborne(w, target)
      if (!air && (bestAir || trackingGround)) continue
      const weight = targetWeight(w, target, d.vhpScan)
      if (!weight) continue
      const targetAt = nearActor(w, p, target)
      if (tankOrigin && Math.max(Math.abs(targetAt.x - p.x), Math.abs(targetAt.y - p.y)) > tankScan)
        continue
      const dist = targetDistanceSquared(w, tankOrigin ?? p, target, targetAt)
      if (
        ((!air || bestAir) && dist > score * weight) ||
        dist > reach ** 2 ||
        (scanLimit !== undefined &&
          (building(d) && airborne(w, target) ? dist > scanLimit ** 2 : dist >= scanLimit ** 2)) ||
        (s.guard && dist > radius ** 2) ||
        ((!target.owner || !e.owner) && !hunt && dist > radius ** 2 && s.retaliation !== target.id)
      )
        continue
      const defended = defends(w, target, e)
      if (!defended && !(s.guard && target.owner)) continue
      const priority = dist / weight + (defended ? 0 : 1e14)
      const worse = priority > score || (priority === score && best && target.id >= best.id)
      if (worse && (!air || bestAir)) continue
      const choice = choose(w, e, target, set)
      if (!choice || !automaticTarget(w, e, target, choice) || dist < choice.meta.minimum ** 2) continue
      const max =
        unit.speed && !s.deployed && (s.guard || hunt || pursue || !e.owner || !target.owner)
          ? hunt
            ? Infinity
            : Math.max(choice.range, radius)
          : (advance && !s.deployed) || pursuesSpy(w.rules, e, target)
            ? Math.max(choice.range, unit.sight * CELL)
            : choice.range
      if (dist > Math.max(max, anticipate) ** 2 || (hold && dist > choice.range ** 2)) continue
      const inAirRange = air && choice.air && dist <= choice.range ** 2
      if (!inAirRange && (trackingGround || bestAir || worse)) continue
      if (!combatContact(w, e, target, area, policy, 'scan')) continue
      bestAir = inAirRange
      score = priority
      best = target
      reservation = choice.id
    }
    if (!best && trackingGround) continue
    if (!best && coil) best = coil
    if (!best && s.guard && (!areaGuard || s.plan)) delete s.guard
    if (best) {
      if (reservation && !d.distributedFire) reserveHit(w, e, best, reservation)
      const pulse = s.guardAt
      haltForAttack(e)
      if (pulse !== undefined) {
        if (watch) s.guardAt = pulse
        if (building(d) && !s.bunker && !d.turretRate)
          e.parts.weapon.readyAt = Math.max(e.parts.weapon.readyAt, w.tick + 1)
        if (d.hoverAttack && s.parked && !s.deployed) s.ascendAt = Math.max(w.tick, pulse) + 1
      }
      if (unit.tags.includes('prism') && w.rules.strategy?.timing) s.guardAt = w.tick
      e.parts.order = { kind: 'attack', target: best.id }
      s.automatic = true
    }
  }
}
