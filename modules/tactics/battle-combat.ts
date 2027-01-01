import { cover, traceShell } from './fire-line.js'
import { direction, turn as turnPlane } from './angles.js'
import { depositsChanged } from './deposits.js'
import { infantryPost } from './garrison.js'
import { assist, enlist, prismDamage } from './prism.js'
import { bunkerOrigin, bunkerHeading } from './bunker.js'
import { cycleGun } from './gattling.js'
import { attackDelay } from './fighter.js'
import { reserveHit } from './estimate.js'
import { airHeight, onRail } from './base.js'
import { hoverAt, planeBank } from './flight.js'
import { prone, pronePower } from './infantry.js'
import { uncloak } from './disguise.js'
import { strikeFlight } from './specials.js'
import { launchWing } from './carrier.js'
import { fireCheck, firingCycle } from './strategy.js'
import { airborne, advanceLift } from './displacement.js'
import {
  verticalImpact,
  leptonDistance,
  movingDistance,
  flakBurst,
  aimTowards,
  aimVehicle,
  guidedFlight,
  guidedLaunch,
  radialDirection,
  airbornePosition,
  verticalBomb,
  SONIC_FRAMES,
  sonicArrival,
  sonicCells,
  flightTicks,
  missileBlast,
  turretMuzzle,
  type BlastPoint,
} from './trajectory.js'
import { entryDuration, standingPoint, infantryOffset } from './walking.js'
import { rocketPath, safeCourse } from './rocket.js'
import { scatter } from './fragments.js'
import { rank, experienceLevel, skilled, trained } from './veterancy.js'
import { damageObstacle, strikeWall } from './walls.js'
import { Vicinity } from './spatial.js'
import { allied } from './model.js'
import { damageDeck, damageDeckAround, demolishBridge } from './bridges.js'
import { radiationSite } from './radiation.js'
import { freeGrapple, connectDisc, support, temporal, warhead } from './effects.js'
import type { System } from '../../packages/simulation/world.js'
import type { Actor, GameWorld, Point, Shell, Tactics } from './model.js'
import { CELL, spawnUnit, facing, distanceSquared, position, stop } from './model.js'
import { beginPass, endPass } from './wing-flight.js'
import { movingCenter } from './travel.js'
import {
  pursue,
  trackTorpedo,
  pursueTorpedo,
  trackAircraft,
  strafeFlight,
  turnTower,
} from './trajectory.js'
import { armorDamage, control, effect, hitDamage, injure, overload, release } from './combat.js'
import {
  finishApproach,
  attackAllowed,
  canSee,
  bombardWeapon,
  operational,
  weaponChoice,
  targetDistanceSquared,
  opportunityTarget,
  mountedGuns,
  combatContact,
  type TargetingPolicy,
} from './targeting.js'
import {
  footprint,
  intactObstacle,
  pointKey,
  level,
  surface,
  building,
  center,
  gridFor,
  facilities,
  nearActor,
  service,
  spec,
  tagged,
} from './base.js'
import type { Network } from './base.js'

// UnitClass 0x736B21. Return to the chassis only after the last round
// and the disappearance of the target. A connected Tank Bunker keeps
// control of its turret. An interrupted pivot resumes at its current angle.
function returnTurret(w: GameWorld, e: Actor) {
  const s = service(e),
    timing = w.rules.strategy!.timing
  if (!timing || s.disabledUntil > w.tick || s.frozenUntil > w.tick) return
  const lift = s.lift
  if (lift?.focus && lift.course?.released === undefined && w.get(lift.focus)) return
  const gate = s.bunker
  if (gate && w.tick >= gate.linked) return
  const type = gate ? s.passengers[0]?.type : e.type
  if (!type || !tagged(w.rules, type, 'turret')) return
  const card = w.rules.strategy!.products[type]!
  const rate = card.turnRate ?? (s.deployed ? card.deployment?.turnRate : undefined)
  if (
    !rate ||
    (s.lastTurretShot !== undefined && w.tick - s.lastTurretShot < (timing.areaGuardRate ?? 36) + 5)
  )
    return
  delete s.lastTurretShot
  const order = e.parts.order
  if (gate && w.tick < gate.entered) {
    // While driving to the foundation, the turret points at its centre
    // while the chassis lines up with the nearest entry cell.
    const p = bunkerOrigin(w, e),
      site = position(e)
    aimVehicle(s, site.x + 0.5 - p.x, site.y + 0.5 - p.y, rate, true, false, w.tick)
    return
  }
  if (order.kind === 'move') {
    const p = movingCenter(w, e)
    const { x, y } = order.destination
    if (x !== p.x || y !== p.y) {
      aimVehicle(s, x - p.x, y - p.y, rate, true, false, w.tick)
      return
    }
  }
  const hull = gate ? Math.round(bunkerHeading(gate, position(e), rate, w.tick) * 32) & 255 : s.hull
  if (hull === undefined) return
  if (gate && !s.turret) {
    s.hull = hull
    s.facing = ((hull + 16) >>> 5) & 7
    return
  }
  aimTowards(s, hull * 256, rate, true, false, w.tick)
  if (s.turret!.until <= w.tick) {
    delete s.turret
    if (gate) s.hull = hull
  }
}

function fire(
  w: GameWorld,
  e: Actor,
  currentGrid: (owner: number) => Network,
  area: () => Vicinity,
  legacyNavalAim: boolean,
  policy: TargetingPolicy,
  mount?: NonNullable<ReturnType<typeof mountedGuns>>[number],
): Shell | undefined {
  const { order } = e.parts,
    s = service(e),
    rider = mount && mount.load.seat >= 0 ? s.passengers[mount.load.seat] : undefined,
    trigger = rider?.gun ?? s,
    state = rider?.gun ?? e.parts.weapon,
    tank =
      w.rules.strategy!.timing && tagged(w.rules, e.type, 'tankbunker') ? s.passengers[0] : undefined,
    def = w.rules.units[rider?.type ?? tank?.type ?? e.type]!,
    d = rider ? w.rules.strategy!.products[rider.type]! : spec(w, e)
  if (s.deployment && w.tick < s.deployment.ready) return
  let target = mount ? mount.target : order.kind === 'attack' ? w.get(order.target) : undefined
  // OpportunityFire controls acquiring a new target during transit.
  // An existing attack uses the track position even without that flag.
  // This lets a drone jump or a squid grab before crossing a full tile.
  const moving =
    !rider &&
    d.driveSteps &&
    w.rules.strategy!.timing &&
    (e.parts.motor.next || s.halt) &&
    (target || def.tags.includes('opportunity'))
      ? movingCenter(w, e)
      : undefined
  if (target && service(target).lift?.source === e.id) {
    state.fireAt = null
    return
  }
  if (
    !target &&
    !mount &&
    order.kind === 'move' &&
    tagged(w.rules, e.type, 'opportunity') &&
    !def.tags.includes('manual-fire') &&
    s.scanAfter <= w.tick
  ) {
    target = opportunityTarget(w, e, area, policy, undefined, undefined, moving)
    // Keep tracking through the pivot instead of pointing the turret
    // back along the route between scans.
    const tracking = d.group === 'vehicle'
    if (tracking && !target) returnTurret(w, e)
    s.scanAfter = w.tick + (target && tracking ? 1 : 6)
  }
  // A linked disc maintains its explicit building order, then guards
  // locally with its primary. A guard shot must never move the disc.
  if (!mount && s.flight?.disc?.arrived && target && service(target).siphon?.source === e.id) {
    if (w.tick < s.scanAfter || w.tick < state.readyAt) return
    target = opportunityTarget(w, e, area, policy)
    if (!target) {
      s.scanAfter =
        w.tick + (w.rules.strategy!.timing!.guardRate ?? 27) + w.random.below('weapon:disc-scan', 3)
      return
    }
  }
  if (
    !mount &&
    s.automatic &&
    s.guardAt !== undefined &&
    building(d) &&
    (w.tick < s.guardAt || (w.tick === s.guardAt && s.passengers.length && infantryPost(w.rules, e.type)))
  )
    return
  const fixed = order.kind === 'bombard' ? order.destination : undefined
  const choice = mount
    ? mount.choice
    : fixed
      ? bombardWeapon(w, e, fixed)
      : target && weaponChoice(w, e, target)
  if (!choice) {
    if (s.structuralBeam) delete s.structuralBeam
    if (s.prismHelpers) delete s.prismHelpers
    state.fireAt = null
    if (def.thresholds.length)
      cycleGun(
        w,
        state,
        def,
        tank ? experienceLevel(w.rules, tank.type, tank) === 2 : rank(w.rules, e) === 2,
        false,
        !tank && building(d),
      )
    return
  }
  const step =
    !mount && s.walk?.slot && !s.halt && target && !building(spec(w, target)) ? s.walk : undefined
  if (step && (step.shift || e.parts.motor.next)) {
    state.fireAt = null
    return
  }
  const fighter = s.flight?.fighter
  const interceptor = s.sortie?.caller ? s.sortie.course : fighter
  if (fighter && fighter.check <= w.tick && fighter.phase === 'approach') {
    const nearest = target ? nearActor(w, position(e), target) : fixed
    if (
      !nearest ||
      choice.range <= 2 * CELL ||
      ((fighter.x - nearest.x * 256) ** 2 + (fighter.y - nearest.y * 256) ** 2) * 10000 >
        choice.range ** 2
    ) {
      delete fighter.entry
      fighter.check = w.tick + 2 + attackDelay(w) + attackDelay(w)
      return
    }
  }
  if (interceptor && (interceptor.phase !== 'approach' || interceptor.check > w.tick)) return
  const p = center(w.rules, e),
    origin = s.bunker ? bunkerOrigin(w, e) : (moving ?? (step ? standingPoint(p, step) : p)),
    aim = target ? (interceptor ? center(w.rules, target) : nearActor(w, p, target)) : (fixed ?? p),
    drop = choice.meta.vertical ? airbornePosition(e) : undefined,
    roof = drop && target && building(spec(w, target)) ? spec(w, target) : undefined,
    // Measure to the whole facade. A bomber can pause here to climb
    // between two cell centres. Shots still store an integer cell.
    edge = drop && target && roof ? nearActor(w, { x: drop.x / 256, y: drop.y / 256 }, target) : aim,
    pass = s.wing?.course,
    launchPoint = drop ?? pass ?? interceptor,
    dist =
      rider && mount
        ? mount.distance!
        : launchPoint
          ? ((launchPoint.x - edge.x * 256) ** 2 + (launchPoint.y - edge.y * 256) ** 2) * 10000
          : target && choice.air
            ? targetDistanceSquared(w, origin, target, aim)
            : moving
              ? movingDistance(origin, aim, !!choice.meta.cellRangefinding) ** 2
              : distanceSquared(choice.meta.cellRangefinding ? p : origin, aim)
  if (tank && s.bunker && dist > choice.range ** 2 && target && w.tick < s.bunker.linked) {
    // Wait for a fresh Guard scan after moving out of range.
    // A deliberate order or a GuardRange pre-aim survives the move.
    const card = w.rules.strategy!.products[tank.type]!
    if (s.automatic && !card.guardRange && w.tick >= state.readyAt) stop(e)
    const turn = card.turnRate
    if (turn && def.tags.includes('turret'))
      aimVehicle(s, aim.x - origin.x, aim.y - origin.y, turn, true, false, w.tick)
  }
  const screen = dist <= choice.range ** 2 ? cover(w, p, aim, choice) : undefined
  // An approaching army keeps its attack orders between steps. Do not
  // survey the house network or look for spotters until a shot can reach.
  if (
    s.walk?.shift ||
    screen === 'blocked' ||
    (!interceptor && pass?.release === undefined && dist > choice.range ** 2) ||
    dist < choice.meta.minimum ** 2 ||
    (target && !attackAllowed(w, e, target)) ||
    !operational(w, e, currentGrid) ||
    (target &&
      !combatContact(w, e, target, area, policy, 'track', order.kind === 'attack' && order.force))
  ) {
    if (s.structuralBeam) delete s.structuralBeam
    if (s.prismHelpers) delete s.prismHelpers
    state.fireAt = null
    if (def.thresholds.length)
      cycleGun(
        w,
        state,
        def,
        tank ? experienceLevel(w.rules, tank.type, tank) === 2 : rank(w.rules, e) === 2,
        false,
        !tank && building(d),
      )
    if (
      !rider &&
      target &&
      (dist < choice.meta.minimum ** 2 || (s.mission?.kind === 'service' && dist > choice.range ** 2))
    )
      stop(e)
    return
  }
  const { weapon, meta, id, air } = choice
  const spinning = !!def.thresholds.length && !!w.rules.strategy!.timing
  if (spinning && !cycleGun(w, state, def, choice.load.level === 2, true, !tank && building(d))) return
  if (meta.effect === 'drain' && w.rules.strategy!.timing && target && d.jumpjet) {
    if (s.flight?.disc?.arrived && s.flight.disc.target === target.id) connectDisc(w, e, target, id)
    return
  }
  if (
    meta.effect === 'erase' &&
    target &&
    service(target).erasers?.some(
      (link) => link.source === e.id && link.seat === (rider ? mount!.load.seat : undefined),
    )
  )
    return
  if (pass && !beginPass(w, pass, aim, choice.range)) return
  if (
    s.structuralBeam &&
    (order.kind !== 'attack' || trigger.lastTarget !== target?.id || s.structuralBeam.weapon !== id)
  )
    delete s.structuralBeam
  const changed = trigger.lastTarget !== (target?.id ?? 0)
  const launch = d.airWing && (!d.airWing.weapon || d.airWing.weapon === id)
  const rail = !!(
    meta.missile &&
    meta.flight?.course?.initialPitch !== undefined &&
    w.rules.strategy?.timing
  )
  if (launch && s.deckPhase !== undefined) {
    // 0x6B7260 polls every ten frames. The ship accepts a new contact
    // after updating the slots (0x6B7B29), then launches on the next poll.
    if (changed || s.deckReady === undefined)
      s.deckReady = w.tick + 20 - ((w.tick + 10 - s.deckPhase) % 10)
  }
  if (changed) {
    if (s.prismHelpers) delete s.prismHelpers
    if (rail) delete s.deckReady
    trigger.burst = 0
    trigger.lastTarget = target?.id ?? 0
    state.fireAt = null
  }
  const rotation = d.turnRate ?? (s.deployed ? d.deployment?.turnRate : undefined)
  if (!rider && rotation) s.hull ??= s.facing * 32
  const turret = tagged(w.rules, e.type, 'turret')
  const rotate = rotation && w.rules.strategy?.timing && !meta.omniFire
  const prior =
    target && e.id < target.id && meta.guidance?.level ? service(target).waterOrigin : undefined
  const bearingTarget = prior
    ? { x: prior.x / 256, y: prior.y / 256 }
    : target && meta.guidance?.level && !building(spec(w, target))
      ? movingCenter(w, target)
      : aim
  // Passengers and opportunity shots never steer a moving hull.
  // On a destroyer, aiming the fixed gun on each scan used to undo
  // the turn onto the next water tile before the first step completed.
  if (
    !rider &&
    !(
      order.kind === 'move' &&
      !turret &&
      (d.group === 'vehicle' || (d.group === 'naval' && !legacyNavalAim)) &&
      def.tags.includes('opportunity')
    )
  ) {
    const housed = tank && w.rules.strategy!.products[tank.type]!
    if (housed && housed.turnRate && s.bunker) {
      if (!s.turret)
        s.hull =
          (Math.round(bunkerHeading(s.bunker, position(e), housed.turnRate, w.tick) * 32) + 256) % 256
      if (
        !aimVehicle(
          s,
          bearingTarget.x - origin.x,
          bearingTarget.y - origin.y,
          housed.turnRate,
          def.tags.includes('turret'),
          !!meta.guidance,
          w.tick,
        )
      )
        return
    } else if (rotate && rotation) {
      if (
        !aimVehicle(
          s,
          bearingTarget.x - origin.x,
          bearingTarget.y - origin.y,
          rotation,
          turret,
          !!meta.guidance,
          w.tick,
        )
      )
        return
    } else if (d.turretRate && w.rules.strategy!.timing) {
      const old = s.turret
      const current = old ? (old.bearing - old.step * Math.max(0, old.until - w.tick)) & 65535 : 0
      const anchor = position(e)
      const turn = turnTower((aim.x - anchor.x) * 256, (aim.y - anchor.y) * 256, d, d.turretRate, current)
      if (!old || turn.bearing !== old.bearing)
        s.turret = { bearing: turn.bearing, step: turn.step, until: w.tick + turn.duration }
      if (changed || !old) state.readyAt = Math.max(state.readyAt, w.tick + turn.delay)
      s.facing = ((current + 4096) >>> 13) & 7
    } else if (!meta.vertical && !pass && !interceptor) s.facing = facing(p, aim)
    if (
      d.turnRate &&
      !w.rules.strategy?.timing &&
      d.group !== 'naval' &&
      !turret &&
      order.kind !== 'move'
    )
      s.hull = s.facing * 32
  }
  if (def.thresholds.length && !w.rules.strategy!.timing)
    cycleGun(w, state, def, false, true, building(d))
  const tube = rider ? facing(p, aim) * 32 : (s.hull ?? s.facing * 32)
  if (launch && s.deckReady !== undefined && (w.tick < s.deckReady || w.tick % 10 !== s.deckPhase)) return
  const reveal = !rider && meta.decloakToFire !== false && (s.cloak || def.tags.includes('stealth'))
  // A V3 has to aim the chassis first. A Boomer has to finish
  // surfacing before the manager can accept its first target.
  if (rail && s.deckPhase !== undefined && s.deckReady === undefined) {
    if (reveal && !uncloak(w, e, true, w.tick)) return
    s.deckReady = w.tick + 20 - ((w.tick + 10 - s.deckPhase) % 10)
  }
  const demolition =
    !rider &&
    !!w.rules.strategy?.timing &&
    d.group === 'infantry' &&
    !!d.demolition &&
    id === d.demolition &&
    id === d.secondary
  if (demolition && w.tick < (s.demolitionReadyAt ?? 0)) return
  if (w.tick < state.readyAt) {
    if (reveal && s.revealedAt !== undefined) uncloak(w, e, true, state.readyAt)
    return
  }
  if (
    state.fireAt === null &&
    w.rules.strategy?.timing &&
    def.tags.includes('prism') &&
    !mount &&
    enlist(w, e, currentGrid)
  )
    return
  if (
    state.fireAt === null &&
    w.rules.strategy?.timing &&
    target &&
    !rider &&
    id === d.demolition &&
    building(spec(w, target))
  ) {
    const veteran = trained(w.rules, e, 'faster') ? w.rules.strategy.veteranSpeed : 100
    state.fireAt =
      w.tick + entryDuration(p, center(w.rules, target), (def.speed * s.speedBoost * veteran) / 10000)
  }
  // A custom Pause, Tilt or SpawnRegenRate can end between two
  // ten-tick polls. A ready round still has to wait for the next one.
  if (rail && s.deckPhase !== undefined) {
    const pivot =
      s.bow === undefined
        ? 0
        : Math.ceil(Math.abs(((s.bow * 32 - s.hull! + 384) % 256) - 128) / d.turnRate!)
    const next = Math.max(w.tick + pivot, s.deckReady ?? 0)
    state.fireAt = next + ((10 + s.deckPhase - (next % 10)) % 10)
  } else {
    // InfantryClass 0x520952 takes FireProne from the ART entry. It
    // defaults to zero, independently of the standing FireUp frame.
    const wind =
      !rider && prone(e)
        ? ((id === d.secondary ? d.secondaryProneWindup : d.proneWindup) ?? 0)
        : (meta.windup ?? def.windup)
    state.fireAt ??= w.tick + (rail || trigger.burst ? 0 : wind)
  }
  if (reveal && !uncloak(w, e, true, state.fireAt)) {
    state.fireAt = Math.max(state.fireAt, s.revealedAt ?? w.tick)
    return
  }
  if (w.tick < state.fireAt) return
  state.fireAt = null
  if (launch && !launchWing(w, e, target, aim)) {
    state.readyAt = w.tick + 5
    return
  }
  if (target && order.kind === 'attack' && def.tags.includes('magnet') && building(spec(w, target)))
    s.structuralBeam ??= { weapon: id, start: w.tick }
  const camouflage = spec(w, e).camouflageDelay
  if (camouflage) s.coverAt = w.tick + 1 + camouflage
  // One aircraft ammo pip covers the whole strafing pass. Between salvos
  // use ordinary ROF, independently of Burst and its inter-round delay.
  const salvos = s.wing ? (meta.strafeSalvos ?? 1) : 1
  // At release 0x418300 aims at the victim. The approach waypoint
  // resumes only after the rack has cycled.
  if (interceptor && !trigger.burst)
    turnPlane(interceptor, aim.x * 256 - interceptor.x, aim.y * 256 - interceptor.y, d.flightTurnRate!)
  // Rounds 1 and 3 share a pylon even when Burst=3.
  if (!rider && s.turret && def.tags.includes('turret') && (tank || rotation) && w.rules.strategy!.timing)
    s.lastTurretShot = w.tick
  const otherBarrel = (trigger.burst % meta.burst) % 2 === 1
  trigger.burst = (trigger.burst + 1) % (meta.burst * salvos)
  const cfg = w.rules.strategy!
  const { load, shooters } = choice
  // OccupyWeapon/EliteOccupyWeapon comes from the next occupant but
  // the building fires it. Never apply the infantry's personal bonuses
  // a second time. Tank bunkers and open-topped vehicles fire normally.
  const post = !!load.crew && infantryPost(w.rules, e.type)
  const interval = !post && skilled(w.rules, load.type, load.level, 'rof') ? cfg.veteranRof : 100
  if (target) reserveHit(w, e, target, id)
  const strength = !post && skilled(w.rules, load.type, load.level, 'firepower') ? cfg.veteranDamage : 100
  if (!trigger.burst && load.crew) s.gunner = (load.seat + 1) % load.crew.length
  const timing = cfg.timing
  // Occupied buildings poll their shared trigger on alternate frames.
  const checks = spinning
    ? 1
    : (d.fireCheckInterval ?? (timing && load.crew && !tagged(w.rules, e.type, 'tankbunker') ? 2 : 1))
  // Automatic orders can already have a separate Guard mission pending.
  if (timing && s.parked && d.jumpjet && d.hoverAttack && !s.deployed) s.ascendAt ??= w.tick + 1
  if (trigger.burst % meta.burst) {
    state.readyAt = w.tick + (interceptor ? 0 : fireCheck(meta.delay, checks))
  } else {
    const adjusted = Math.floor((weapon.rof * interval) / 100)
    // Divide by the shooter count before applying the post's ROF bonus.
    const reload = timing
      ? Math.floor((Math.floor(adjusted / shooters) * 100) / load.interval)
      : Math.floor((weapon.rof * interval * load.interval) / (10000 * shooters))
    const spacing = launch && d.airWing?.spacing
    state.readyAt =
      w.tick +
      (spacing && s.hangar?.some((bay) => !bay.plane)
        ? spacing
        : firingCycle(reload, def.windup, meta, d.fireRatePercent, checks).cooldown +
          (rail ? (meta.windup ?? 0) : 0))
  }
  // The sapper's reload limits repeated demolitions, not the sidearm.
  if (demolition && !trigger.burst) {
    s.demolitionReadyAt = state.readyAt
    state.readyAt = w.tick + 1
    s.scanAfter = w.tick + 1
  }
  if (d.distributedFire && timing?.guardRate && !trigger.burst && s.automatic) {
    // The Aegis releases its guard target after a salvo. Dropping the
    // flag in the control map restores the ordinary weapon ROF.
    const scan = timing.guardRate + w.random.below('weapon:distributed', 3)
    state.readyAt = Math.max(state.readyAt, w.tick + scan)
    if (order.kind === 'attack') {
      s.scanAfter = w.tick + scan
      stop(e)
    }
  }
  // A non-final ground attack fires one burst. Obstacle orders run until the
  // obstruction is destroyed, and a final bombardment remains continuous.
  if (
    !trigger.burst &&
    order.kind === 'bombard' &&
    !order.obstacle &&
    s.plan?.active?.type === 'order:bombard'
  )
    stop(e)
  if (!rider && !fighter && d.ammo && (!timing || !trigger.burst) && !--s.ammo) {
    if (s.wing) {
      s.wing.returning = true
      if (pass) endPass(w, pass, aim, choice.range, def.speed)
    } else if (s.sortie?.caller) {
      s.sortie.returning = true
      if (interceptor) {
        interceptor.phase = 'return'
        interceptor.check = w.tick + weapon.rof
      }
    } else s.mission = { kind: 'rearm', target: s.factory }
    stop(e)
  }
  if (fighter && d.ammo && !trigger.burst) {
    fighter.release = w.tick + weapon.rof
    fighter.check = fighter.release + attackDelay(w)
  }
  const power = e.owner && !timing ? support(w, e, currentGrid) : 0
  const lenses = s.prismHelpers?.filter((id) => {
    const helper = w.get(id)
    return (
      helper &&
      helper.owner === e.owner &&
      !service(helper).assisting &&
      operational(w, helper, currentGrid)
    )
  }).length
  if (s.prismHelpers) delete s.prismHelpers
  const flight = meta.effect === 'airstrike' && target ? cfg.products[load.type]?.strikeTeam : undefined
  const recharge = flight ? (load.level === 2 ? flight.eliteRecharge : flight.recharge) : 0
  const team = flight?.aircraft && timing?.flightLevel ? s.designation : undefined
  const launchTeam =
    !team ||
    (team.finished !== undefined && (team.target !== target?.id || team.finished + recharge <= w.tick))
  const planes = flight && launchTeam ? (load.level === 2 ? flight.elitePlanes : flight.planes) : 0
  const heading = tube
  const second = meta.burst === 2 && otherBarrel
  // Range uses the nearest footprint tile, but cruise missiles steer at
  // the geometric centre. Keep integer offsets in half-cells in the save.
  const structure =
    meta.flight?.course && target && building(spec(w, target)) ? spec(w, target) : undefined
  const offset =
    structure && target
      ? {
          x: (position(target).x - aim.x) * 2 + structure.width - 1,
          y: (position(target).y - aim.y) * 2 + structure.height - 1,
        }
      : undefined
  // A shooter earlier in the original object list sees the previous
  // height at launch. Projectiles move after both actors have updated.
  const bob = target ? service(target).hover : undefined
  const targetHeight =
    target && e.id < target.id && meta.guidance?.level ? (bob?.prior ?? bob?.height) : bob?.height
  const candidatePath =
    meta.missile && meta.flight?.course
      ? rocketPath(
          meta.flight,
          weapon.speed,
          aim.x - p.x + (offset?.x ?? 0) / 2,
          aim.y - p.y + (offset?.y ?? 0) / 2,
          heading,
          second,
          targetHeight,
        )
      : undefined
  const path =
    candidatePath &&
    safeCourse(
      candidatePath,
      p,
      w.rules.map,
      aim.x - p.x + (offset?.x ?? 0) / 2,
      aim.y - p.y + (offset?.y ?? 0) / 2,
      meta.flight!.course!.body,
    )
      ? candidatePath
      : undefined
  // The muzzle follows thrust, not the last cell boundary crossed.
  // A large building has one fuse volume around its centre, not a
  // separate one around every corner cell.
  const bomb =
    drop && meta.vertical
      ? verticalBomb(
          drop,
          roof && target
            ? {
                x: position(target).x + (roof.width - 1) / 2,
                y: position(target).y + (roof.height - 1) / 2,
              }
            : aim,
          s.flight?.disc ? direction(s.flight.disc) / 8192 : (s.flightHeading ?? s.facing),
          d.muzzle,
          meta.vertical,
        )
      : undefined
  const altitude = air && target ? airHeight(w, target) : (targetHeight ?? 0)
  // The jump itself follows the exact standing points. A weapon
  // using CellRangefinding still uses cell centres to *select* its prey.
  const jump = timing && !mount && target && (meta.effect === 'infest' || meta.effect === 'bite')
  const standing = (a: Actor, cell: Point) => {
    const status = service(a)
    return spec(w, a).group === 'infantry'
      ? standingPoint(cell, status.walk ?? infantryOffset(status.subcell))
      : cell
  }
  const launchFrom = jump ? standing(e, moving ?? p) : (moving ?? p)
  const contact = jump && target ? standing(target, aim) : bearingTarget
  let guided: ReturnType<typeof guidedFlight> | undefined
  let launchZ: number | undefined
  let pursuit: Shell['pursuit']
  if (meta.guidance && timing) {
    const bearing = interceptor
      ? direction(interceptor) >>> 8
      : rider || meta.guidance.level || meta.guidance.courseLock
        ? tube
        : s.facing * 32
    const muzzle = id === d.secondary ? undefined : d.muzzle
    const origin = guidedLaunch(
      interceptor ? { x: interceptor.x / 256, y: interceptor.y / 256 } : launchFrom,
      bearing,
      muzzle,
      otherBarrel,
      interceptor ? planeBank(interceptor, d.rollAngle) : 0,
    )
    if (interceptor) {
      origin.z += s.flight!.height
      launchZ = origin.z
    }
    // A structure's FLH is measured from the foundation pivot.
    if (building(d) && muzzle) {
      const anchor = position(e)
      const point = turretMuzzle((aim.x - anchor.x) * 256, (aim.y - anchor.y) * 256, d)
      origin.x = anchor.x * 256 + point.x
      origin.y = anchor.y * 256 + point.y
    }
    const aircraft = !!target && spec(w, target).group === 'aircraft'
    const segments = d.radialFireSegments
    let radial: number | undefined
    if (segments && !rider) {
      const step = s.radialSegment ?? 0
      radial = radialDirection(tube, segments, step)
      s.radialSegment = (step + 1) % segments
    }
    guided = guidedFlight(
      origin,
      contact,
      bearing,
      altitude,
      weapon.speed,
      meta.guidance,
      target && meta.guidance.level ? hoverAt(w, target) : undefined,
      meta.guidance.level || air
        ? {
            air,
            ...(radial !== undefined ? { radial } : {}),
            aircraft,
            start: w.tick,
            id: e.id + trigger.burst,
            variation: w.rules.strategy!.missileRotVariation ?? 25,
          }
        : undefined,
    )
    if (target && meta.guidance.level && meta.homing && !building(spec(w, target))) {
      pursuit = trackTorpedo(
        origin,
        { x: contact.x * 256, y: contact.y * 256, z: altitude },
        bearing,
        e.id + trigger.burst,
      )
    }
    if (air && target && meta.homing && !meta.guidance.level) {
      const fuse = { ...airbornePosition(target, w), z: altitude }
      pursuit = trackAircraft(
        origin,
        fuse,
        bearing,
        !!meta.guidance.courseLock,
        aircraft,
        e.id + trigger.burst,
        radial,
      )
    }
  }
  const flier = meta.flakScatter && target ? airbornePosition(target, w) : undefined
  const flak =
    meta.flakScatter && timing?.ballisticScatter !== undefined
      ? flakBurst(
          building(d) ? position(e) : origin,
          flier ? { x: flier.x / 256, y: flier.y / 256 } : aim,
          d,
          altitude,
          weapon.range,
          w.random.below('weapon:flak', 2 * timing.ballisticScatter + 1),
          w.random.below('weapon:flak', 8192),
        )
      : undefined
  const shell =
    meta.arcing && timing && weapon.speed && !flight && !meta.flight
      ? traceShell(w, e, d, moving ?? position(e), aim, {
          gravity: timing.gravity,
          walls: !!meta.subjectToWalls && !air,
          cliffs: !!meta.subjectToCliffs && !air,
          target: target?.id,
          height: targetHeight ?? 0,
          second: otherBarrel,
        })
      : undefined
  const blast = bomb?.blast ?? flak ?? shell?.blast ?? (pursuit ? undefined : guided?.blast)
  const impactCell = shell ? shell.impact : screen
  // Cosmetic lifetimes and sibling removal never consume a flight step.
  let due: number
  if (pursuit && !pursuit.level) due = w.tick + guided!.ticks
  else if (pass && meta.strafeSalvos && weapon.speed) {
    const travel = strafeFlight({ ...pass, z: s.flight!.height }, aim, weapon.speed, altitude)
    due = w.tick + travel
  } else if (timing && (meta.effect === 'bomb' || meta.effect === 'erase' || meta.effect === 'squid')) {
    due = w.tick
  } else if (bomb || guided) {
    due = w.tick + (bomb ?? guided)!.ticks + Number(!!jump)
    if (jump && target) {
      // A drone attached to a vehicle inflicts the first hit on
      // the following tick. Infantry take the hit on landing.
      if (meta.effect === 'infest' && spec(w, target).group !== 'infantry') due--
      const offset = (q: Point) => ({
        x: Math.round((q.x - p.x) * 256),
        y: Math.round((q.y - p.y) * 256),
      })
      if (due > w.tick) s.leap = { start: w.tick, due, from: offset(launchFrom), to: offset(contact) }
    }
  } else if (shell) {
    due = w.tick + shell.ticks
  } else if (flight?.aircraft && timing?.flightLevel) due = w.tick + weapon.rof
  else if (meta.diskCharge) due = w.tick + meta.diskCharge
  else if (meta.ambient) due = w.tick + sonicArrival(p, aim)
  else
    due =
      w.tick +
      (rail ? (meta.windup ?? 0) : 0) +
      (flight?.arrival ?? path?.length ?? flightTicks(dist, weapon.speed, meta.flight))
  if (
    target?.owner &&
    (!def.tags.includes('dive') || meta.decloakToFire !== false) &&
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
      ...(rider && mount ? { passenger: rider.type, seat: mount.load.seat } : {}),
      ...(post ? { window: load.seat } : {}),
      owner: e.owner,
      weapon: id,
      ...p,
      aimX: (impactCell ?? aim).x,
      aimY: (impactCell ?? aim).y,
      ...(pursuit ? { tracking: true } : {}),
      ...(lenses ? { prismCount: lenses } : {}),
      ...(timing && meta.burst > 1 ? { secondBarrel: otherBarrel } : {}),
      ...(launchZ !== undefined ? { launchZ } : {}),
      ...(interceptor
        ? { launchX: interceptor.x, launchY: interceptor.y }
        : moving
          ? { launchX: moving.x * 256, launchY: moving.y * 256 }
          : {}),
      ...(target ? { target: target.id } : {}),
      ...(planes ? { planes } : {}),
      ...(bomb
        ? { dropX: bomb.blast.x, dropY: bomb.blast.y, dropHeight: drop!.z + (d.muzzle?.height ?? 0) }
        : {}),
      ...(shell ? { launchSpeed: shell.speed, shellSteps: shell.ticks, arcHeight: shell.arcHeight } : {}),
      due,
    },
    undefined,
    area,
  )
  // ElectricAssault establishes a charging link. Its nominal damage
  // is not dealt to the friendly structure and does not set the level.
  if (meta.electricAssault) {
    if (target && !mount) s.chargeTarget = target.id
    return
  }
  // The carrier orders a launch. Only its aircraft deliver damage.
  if (launch) return
  if (flight && target) {
    // Older rules without an aircraft definition still use a timed flyby.
    const missile = cfg.weapons[flight.weapon]!
    if (!timing?.flightLevel || !flight.aircraft) state.readyAt = w.tick + recharge
    if (flight.aircraft) {
      if (launchTeam || team?.target !== target.id)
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
    ...(rider && mount ? { seat: mount.load.seat } : {}),
    owner: e.owner,
    weapon: id,
    ...(meta.centered ? p : (impactCell ?? aim)),
    due: meta.ambient ? w.tick : due,
    ...(blast ? { blast } : {}),
    ...(pursuit ? { pursuit } : {}),
    ...(meta.ambient ? { wave: { from: { ...p }, age: 0 } } : {}),
    air,
    ...(target && !impactCell ? { intended: target.id } : {}),
    ...(tank && load.damage !== 100 ? { bunkerDamage: load.damage } : {}),
    ...(lenses ? { prismCount: lenses } : {}),
    multiplier: Math.floor(
      ((strength + power * cfg.prismSupport) * (tank ? 100 : load.damage) * s.attackBoost) / 10000,
    ),
    ...(target && !impactCell && !meta.centered && (meta.homing || !weapon.speed)
      ? { target: target.id }
      : {}),
  }
  // The projectile owns the payload. A destroyed rocket detonates
  // where it was intercepted, even after a save/load or launcher loss.
  if (meta.missile && due > w.tick) {
    const missile = spawnUnit(w, { ...p, type: meta.missile, owner: e.owner })
    missile.parts.missile = {
      from: { ...p },
      launch: w.tick,
      shot,
      ...(path
        ? {
            heading,
            ...(targetHeight ? { targetHeight } : {}),
            ...(offset ? { offset } : {}),
            ...(second ? { second: true as const } : {}),
          }
        : {}),
    }
    service(missile).facing = facing(p, aim)
    return
  }
  return shot
}

function pulse(w: GameWorld, shot: Shell, area: () => Vicinity) {
  const wave = shot.wave!
  const ambient = w.rules.strategy!.weapons[shot.weapon]!.ambient!
  const strength = w.rules.strategy!.timing
    ? Math.floor((ambient * (shot.multiplier ?? 100)) / 100)
    : ambient
  const weapon = w.rules.weapons[shot.weapon]!
  const target = shot.target && w.get(shot.target)
  const rescue = target && allied(w.rules, shot.owner, target.owner)
  const aim = target ? nearActor(w, wave.from, target) : shot
  const age = wave.age++
  const floor = surface(w)
  const depth = level(floor, wave.from)
  if (age === sonicArrival(wave.from, aim))
    effect(
      w,
      'weapon:impact',
      {
        x: aim.x,
        y: aim.y,
        ...(aim.under ? { under: true } : {}),
        weapon: shot.weapon,
        source: shot.source,
        air: false,
        ...(target ? { target: target.id } : {}),
      },
      undefined,
      area,
    )
  for (const cell of sonicCells(wave.from, aim, age)) {
    for (const victim of area().ordered(cell, 0)) {
      if (
        !w.get(victim.id) ||
        victim.id === shot.source ||
        airborne(w, victim) ||
        // The dolphin's wave follows the water through a bridge.
        (floor.map.levels && Math.abs(level(floor, position(victim)) - depth) > 1) ||
        distanceSquared(nearActor(w, cell, victim), cell)
      )
        continue
      if (allied(w.rules, shot.owner, victim.owner)) {
        if (rescue && victim === target) {
          freeGrapple(w, victim)
          return false
        }
        continue
      }
      if (rescue) continue
      const ratio = weapon.verses[w.rules.units[victim.type]!.armor] ?? 0
      const power = pronePower(victim, strength, w.rules.strategy!.weapons[shot.weapon]?.proneDamage)
      const damage = armorDamage(power, ratio, !!w.rules.strategy!.timing, w.rules.strategy!.maxDamage)
      if (damage) deal(w, victim, damage, shot, area)
    }
  }
  shot.due = w.tick + 1
  return wave.age < SONIC_FRAMES
}

function waterPoint(w: GameWorld, e: Actor) {
  const point = movingCenter(w, e)
  return { x: Math.round(point.x * 256), y: Math.round(point.y * 256), z: service(e).hover?.height ?? 0 }
}
function airPoint(w: GameWorld, e: Actor) {
  const p = airbornePosition(e, w)
  p.z = airHeight(w, e)
  return p
}
function airDistance(w: GameWorld, e: Actor, blast: BlastPoint) {
  const p = airPoint(w, e)
  return leptonDistance(p.x - blast.x, p.y - blast.y, p.z - blast.z) * 100
}
function blastDistance(point: Point, blast: BlastPoint, height = 0) {
  const x = point.x * 256 - blast.x,
    y = point.y * 256 - blast.y,
    z = height - blast.z
  return leptonDistance(x, y, z) * 100
}

function impact(
  w: GameWorld,
  shot: Shell,
  area: () => Vicinity,
  blast: BlastPoint | undefined = shot.blast,
) {
  const template = w.rules.weapons[shot.weapon]!,
    weapon = shot.prismCount
      ? {
          ...template,
          damage: prismDamage(template.damage, shot.prismCount, w.rules.strategy!.prismSupport),
        }
      : shot.deathDamage === undefined
        ? template
        : { ...template, damage: shot.deathDamage },
    target = shot.target ? w.get(shot.target) : undefined
  const meta = w.rules.strategy!.weapons[shot.weapon]!
  // Direct contact snaps to the moving target. Centre CellSpread on
  // that point, not its grid reservation. In boris-aa a single SAM
  // can hit both jets even when their reserved cells differ.
  const directHit = !!shot.pursuit && !blast && !!target
  if (directHit && target && weapon.radius)
    blast = shot.pursuit!.level ? waterPoint(w, target) : airPoint(w, target)
  if (blast && shot.intended && meta.vertical && !shot.deathExplosion && w.rules.strategy!.timing) {
    const site = w.get(shot.intended)
    if (site && building(spec(w, site))) blast = verticalImpact(blast, position(site), spec(w, site))
  }
  const aim = blast
    ? {
        x: Math.min(w.rules.map.width - 1, Math.max(0, Math.round(blast.x / 256))),
        y: Math.min(w.rules.map.height - 1, Math.max(0, Math.round(blast.y / 256))),
      }
    : target
      ? nearActor(w, shot, target)
      : { x: shot.x, y: shot.y }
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
        ...(shot.pursuit ? { directHit } : {}),
        ...(blast
          ? {
              blastX: blast.x,
              blastY: blast.y,
              ...(shot.air || (meta.missile && shot.blast) ? { blastZ: blast.z } : {}),
            }
          : {}),
        ...(contact ? { target: contact.id } : {}),
      },
      undefined,
      area,
    )
  // Secondary bounces require another occupied, non-building cell.
  // A residual ray on bare ground cannot seed a new fan (0x46A3E0).
  if (
    meta.shrapnel &&
    ((shot.fragment && !w.rules.strategy!.timing) || (contact && !building(spec(w, contact))))
  )
    scatter(w, shot, aim, area)
  if (meta.radiation && !shot.air) radiationSite(w, aim, shot.weapon, shot.source)
  if (!shot.air && weapon.mode === 'damage' && weapon.damage > 0) {
    const fields = w.globals.economy!.deposits
    const radius = Math.ceil(weapon.radius / CELL)
    for (let x = aim.x - radius; x <= aim.x + radius; x++)
      for (let y = aim.y - radius; y <= aim.y + radius; y++) {
        const k = pointKey(w, { x, y }),
          f = fields[k]
        if (f && distanceSquared(f, aim) <= weapon.radius ** 2) {
          if (--f.amount <= 0) delete fields[k]
          depositsChanged(fields, k)
        }
      }
  }
  const mapKey = aim.x + aim.y * w.rules.map.width
  const obstacle = w.rules.map.match!.obstacles[mapKey]
  // Record the detonation plane before damage can collapse the deck and
  // expose its base. A non-homing round keeps the plane it was aimed at.
  const lower = target ? position(target).under : shot.under
  const impactLevel =
    !shot.air && w.rules.map.match!.underDeck?.[mapKey]
      ? level(surface(w), { x: aim.x, y: aim.y, ...(lower ? { under: true } : {}) })
      : undefined
  const onDeck =
    !shot.air &&
    w.rules.map.match!.bridges[mapKey] &&
    weapon.mode === 'damage' &&
    !lower &&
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
  let struckWall = false
  if (onDeck)
    damageDeckAround(w, aim, Math.floor((weapon.damage * (shot.multiplier ?? 100)) / 100), shot.source)
  if (
    !shot.air &&
    (meta.breach || (obstacle && weapon.mode === 'damage' && tagged(w.rules, obstacle, 'tree')))
  ) {
    const amount = Math.floor((weapon.damage * (shot.multiplier ?? 100)) / 100)
    if (meta.breach && !onDeck && !lower) damageDeck(w, aim, amount, shot.source)
    if (meta.breach && !lower)
      struckWall = strikeWall(w, aim, amount, shot.source, (site, n) => {
        injure(
          w,
          site,
          n,
          shot.source,
          false,
          area,
          shot.weapon,
          !!shot.special || !!shot.deathExplosion,
          false,
          shot.owner,
        )
      })
    if (!struckWall) damageObstacle(w, aim, amount, shot.source)
  }
  if (!weapon.radius && shot.intended && !direct) return
  // Fixed membership and ascending IDs, as in World.entities(). A prior
  // hit or a chained effect may have removed a candidate in the meantime.
  const candidates = direct
    ? [direct]
    : shot.air && blast
      ? area().airUnits
      : area().ordered(
          aim,
          blast
            ? Math.ceil(weapon.radius / CELL) + (shot.pursuit?.level ? 1 : 0)
            : Math.floor(weapon.radius / CELL),
        )
  // The projectile receives its attacker's firepower before the target
  // applies distance falloff and Verses (0x6fdc42). A veteran GI does
  // floor(floor(15 * 1.10) * 0.25) = 4 against heavy armour.
  const native = !!w.rules.strategy!.timing
  const maximum = w.rules.strategy!.maxDamage
  const basePower =
    shot.bunkerDamage === undefined
      ? weapon.damage
      : Math.trunc((weapon.damage * shot.bunkerDamage) / 100)
  const payload =
    native && (basePower !== weapon.damage || (shot.multiplier !== undefined && shot.multiplier !== 100))
      ? { ...weapon, damage: Math.floor((basePower * (shot.multiplier ?? 100)) / 100) }
      : weapon
  // Ground fire has no intended entity. Resolve its first contact in
  // stable ID order, including warheads that consume a hit without damage.
  let contacted = false
  for (const victim of candidates) {
    if (contacted && !weapon.radius) break
    if (
      !w.get(victim.id) ||
      (((shot.fragment && !native) || !meta.affectsAllies) && allied(w.rules, shot.owner, victim.owner))
    )
      continue
    if (airborne(w, victim) !== shot.air || onRail(w, victim)) continue
    // DamageArea (0x4896DD) skips the source, including the owner of
    // an attached charge. The dedicated crush path does not use shots.
    if (
      shot.source === victim.id &&
      (native ? !tagged(w.rules, victim.type, 'damage-self') : tagged(w.rules, victim.type, 'suicide'))
    )
      continue
    const nearest = nearActor(w, aim, victim)
    const squared = distanceSquared(nearest, aim)
    if (!blast && squared > weapon.radius ** 2) continue
    // At zero scatter a 40-point flak round still deals 58 to none
    // armour. Apply the minimum one lepton before the 150% multiplier.
    let distance =
      meta.flakScatter && blast
        ? Math.max(100, airDistance(w, victim, blast))
        : shot.pursuit?.level && blast
          ? blastDistance(movingCenter(w, victim), blast, service(victim).hover?.height)
          : shot.pursuit && blast
            ? airDistance(w, victim, blast)
            : blast && (squared || !building(spec(w, victim)))
              ? blastDistance(nearest, blast, service(victim).hover?.height)
              : Math.floor(Math.sqrt(squared))
    if (!shot.air && (impactLevel !== undefined || nearest.under)) {
      const terrain = surface(w)
      const dz = level(terrain, nearest) - (impactLevel ?? level(terrain, aim))
      if (dz) distance = Math.floor(Math.hypot(distance, dz * 10400))
    }
    if (distance > weapon.radius) continue
    const def = w.rules.units[victim.type]!
    if (
      def.tags.includes('wall') &&
      (!meta.breach ||
        (struckWall && Math.max(Math.abs(nearest.x - aim.x), Math.abs(nearest.y - aim.y)) <= 1))
    )
      continue
    if (
      meta.shrapnel &&
      !contact &&
      (!shot.fragment || native) &&
      !contacted &&
      !building(spec(w, victim))
    )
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
          shot.seat,
        )
      continue
    }
    const planter = w.get(shot.source)
    if (
      native &&
      planter &&
      shot.weapon === spec(w, planter).demolition &&
      victim.id === shot.intended &&
      building(spec(w, victim)) &&
      !def.tags.includes('c4-proof')
    ) {
      // C4 arms a building timer independent of the anti-vehicle secondary
      // and of an Ivan bomb already attached to the same object.
      const host = service(victim)
      if (host.shieldUntil <= w.tick)
        host.c4 ??= {
          source: shot.source,
          owner: shot.owner,
          weapon: shot.weapon,
          due: w.tick + Math.max(1, w.rules.strategy!.c4Delay ?? 26),
        }
      if (planter.parts.order.kind === 'attack' && planter.parts.order.target === victim.id) stop(planter)
      continue
    }
    if (def.tags.includes('repairhut') && victim.id === shot.intended) {
      if (meta.effect === 'bomb') warhead(w, shot, victim, 0)
      else if (planter && shot.weapon === spec(w, planter).demolition)
        demolishBridge(w, victim, shot.source)
      if (planter?.parts.order.kind === 'attack' && planter.parts.order.target === victim.id)
        stop(planter)
      continue
    }
    // Planting C4 on a structure bypasses the anti-vehicle warhead table.
    const source = w.get(shot.source)
    const demolition =
      source &&
      shot.weapon === spec(w, source).demolition &&
      victim.id === shot.intended &&
      building(spec(w, victim)) &&
      !def.tags.includes('c4-proof')
    const power = pronePower(victim, payload.damage, meta.proneDamage)
    const hit = power === payload.damage ? payload : { ...payload, damage: power }
    let base = demolition ? payload.damage : hitDamage(hit, def.armor, distance, native, maximum)
    // Each occupied cell contributes its own attenuated blast. Apply a
    // single aggregate hit to avoid multiple deaths and duplicate effects.
    if (weapon.radius && (!meta.singleBlast || shot.deathExplosion) && building(spec(w, victim))) {
      base = 0
      for (const tile of footprint(position(victim), spec(w, victim))) {
        const dist = distanceSquared(tile, aim)
        // 0x48979e. The cell under a detonation gets a direct hit
        // up to two elevation steps. Above this, subtract the same
        // allowance from the three-dimensional distance. Other
        // foundation cells never receive this allowance.
        if (blast && !dist && blast.z > 208 && native)
          base += hitDamage(
            payload,
            def.armor,
            Math.max(0, blastDistance(tile, blast) - 20800),
            native,
            maximum,
          )
        else if (blast && dist)
          base += hitDamage(payload, def.armor, blastDistance(tile, blast), native, maximum)
        else if (dist <= weapon.radius ** 2)
          base += hitDamage(payload, def.armor, Math.floor(Math.sqrt(dist)), native, maximum)
      }
    }
    if ((!demolition && !weapon.verses[def.armor]) || warhead(w, shot, victim, base) || !base) continue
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
    deal(w, victim, base, shot, area, payload.damage)
    if (
      host &&
      (meta.affectsAllies || !allied(w.rules, shot.owner, host.owner)) &&
      (!tagged(w.rules, host.type, 'wall') || meta.breach)
    ) {
      const hit = hitDamage(payload, w.rules.units[host.type]!.armor, 0, native, maximum)
      if (hit) deal(w, host, hit, shot, area)
    }
  }
}

function deal(
  w: GameWorld,
  victim: Actor,
  base: number,
  shot: Shell,
  area: () => Vicinity,
  incomingPower = base,
) {
  const reduction = trained(w.rules, victim, 'stronger') ? w.rules.strategy!.veteranArmor : 100
  const post = w.rules.strategy!.timing ? 100 : (shot.multiplier ?? 100)
  injure(
    w,
    victim,
    Math.max(1, Math.floor((base * post * 100) / (reduction * service(victim).armorBoost))),
    shot.source,
    true,
    area,
    shot.weapon,
    !!shot.special || !!shot.deathExplosion,
    false,
    shot.owner,
    { power: incomingPower },
  )
  // MutateExplosion is a 10,000-power area hit. Only a lethal hit on
  // human ground infantry plays InfDeath=9. Preserve normal death weapons.
  if (
    shot.special === 'mutate' &&
    victim.parts.health.hp === 0 &&
    spec(w, victim).group === 'infantry' &&
    !spec(w, victim).jumpjet &&
    !tagged(w.rules, victim.type, 'mutation-lethal')
  ) {
    const frames = w.rules.strategy!.mutationFrames
    if (frames)
      (w.globals.economy!.mutations ??= []).push({
        ...position(victim),
        owner: shot.owner,
        subcell: service(victim).subcell,
        at: w.tick + frames,
      })
  }
}

export function disengage(w: GameWorld, moveLifts = false) {
  // Resolve invalid orders before releasing their victims. A dropped vehicle
  // can kill a second tractor, even one with a smaller id. Repeat until all
  // remaining links are live, without advancing a flight twice.
  let dropped: boolean
  do {
    const lifted: Actor[] = []
    dropped = false
    const actors = w.roster()
    for (const e of actors) {
      if (!w.remains(actors, e)) continue
      const s = service(e)
      if (s.lift) lifted.push(e)
      if (s.erasers) temporal(w, e, false)
      const mission = s.mission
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
      if (!target && finishApproach(w, e)) continue
      if (!target || !attackAllowed(w, e, target)) stop(e)
    }
    for (const e of lifted) if (w.get(e.id) && advanceLift(w, e, moveLifts)) dropped = true
    moveLifts = false
  } while (dropped)
}
// Victory is evaluated after the normal projectile pass. Resolve only
// newly queued, immediate explosions, including their secondary blasts.
// Never advance the rest of the flight and projectile clocks twice.
export function defeatHouse(w: GameWorld, owner: number, keepWalls: boolean) {
  const shots = w.globals.shots
  let kept = shots.length
  let index: Vicinity | undefined,
    nextId = 0
  const area = () => {
    if (!index || nextId !== w.state.nextEntityId) {
      index = new Vicinity(w.rules, w.roster(), facilities(w).profiles)
      nextId = w.state.nextEntityId
    }
    return index
  }
  // A garrison can evacuate its crew into new entities. Controllers
  // release their captives to the original house through normal death.
  let removed: boolean
  do {
    removed = false
    for (const e of w.entities()) {
      if (e.owner !== owner || e.parts.missile || e.parts.control.controller !== null) continue
      // Leave the original segments in place. Explosions and normal
      // wall-breaking weapons can still destroy them after elimination.
      if (keepWalls && tagged(w.rules, e.type, 'wall')) continue
      injure(w, e, e.parts.health.hp, 0, false, area, undefined, false, true)
      if (!w.get(e.id)) removed = true
    }
    for (let i = kept; i < shots.length; i++) {
      const shot = shots[i]!
      if (shot.due > w.tick) shots[kept++] = shot
      else impact(w, shot, area)
    }
    shots.length = kept
  } while (removed)
}

// A read-only replay needs the original sequence of shots, even when
// both the old and current system use exactly the same snapshot layout.
export function battleCombat(legacyNavalAim: boolean, policy: TargetingPolicy): System<Tactics> {
  const version = policy.preferAir
    ? legacyNavalAim
      ? 'battle-10-land'
      : 'battle-10'
    : legacyNavalAim
      ? 'battle-8'
      : 'battle-9'
  return {
    id: 'combat:resolve',
    version: policy.combatSight ? version + '-contact' : version,
    after: ['grid:move'],
    update: resolveCombat(legacyNavalAim, policy),
  }
}

function resolveCombat(legacyNavalAim: boolean, policy: TargetingPolicy) {
  return (w: GameWorld) => {
    // No impacts occur until the firing pass has finished. The power
    // grid is invariant throughout it and idle armies need no survey.
    const grids: Network[] = []
    const currentGrid = (owner: number) => (grids[owner] ??= gridFor(w, owner, facilities(w).combatPower))
    let index: Vicinity | undefined,
      nextId = 0
    // Firing itself never moves units. Impacts can unload a garrison or
    // pull a target. Rebuild for those changes, filter removals on lookup.
    const area = () => {
      if (!index || nextId !== w.state.nextEntityId) {
        index = new Vicinity(w.rules, w.roster(), facilities(w).profiles)
        nextId = w.state.nextEntityId
      }
      return index
    }
    // The impact pass below must continue to see live power changes.
    const spotters = Object.assign(() => area(), { grid: currentGrid })
    const arriving: Actor[] = []
    const actors = w.roster(),
      { profiles } = facilities(w)
    for (let i = 0; i < actors.length; i++) {
      const e = actors[i]!,
        profile = profiles[i]!
      if (!w.remains(actors, e)) continue
      if (e.parts.service?.leap) continue
      if (e.parts.missile) {
        if (e.parts.missile.shot.due <= w.tick) arriving.push(e)
      } else if (e.owner || e.parts.order.kind === 'attack') {
        // Idle guns with no pending cooldown work are already in the state
        // the no-target branch of fire() would write back.
        if (e.parts.service?.assisting) {
          assist(w, e, currentGrid)
          continue
        }
        const { weapon, order } = e.parts
        if (
          (order.kind === 'idle' && (e.parts.service?.turret || e.parts.service?.bunker)) ||
          (order.kind === 'move' &&
            e.parts.service &&
            profile.turret &&
            !(profile.opportunity && profile.product.group === 'vehicle'))
        )
          returnTurret(w, e)
        const s = service(e)
        const mounts =
          order.kind !== 'bombard' && s.passengers.length
            ? mountedGuns(w, e, spotters, policy)
            : undefined
        if (mounts) {
          for (const mount of mounts) {
            const shot = fire(w, e, currentGrid, spotters, legacyNavalAim, policy, mount)
            if (shot) w.globals.shots.push(shot)
          }
          continue
        }
        if (
          (order.kind === 'idle' ||
            (order.kind === 'move' &&
              !s.passengers.length &&
              !s.prismHelpers &&
              !profile.unit.thresholds.length &&
              (s.scanAfter > w.tick || !profile.opportunity))) &&
          !weapon.heat &&
          !weapon.spool &&
          weapon.fireAt === null &&
          !s.structuralBeam
        )
          continue
        let shot = fire(w, e, currentGrid, spotters, legacyNavalAim, policy)
        if (shot) {
          w.globals.shots.push(shot)
          if (
            e.parts.service?.flight?.fighter ||
            (e.parts.service?.sortie?.caller && e.parts.service.sortie.course)
          ) {
            const count = w.rules.strategy!.weapons[shot.weapon]!.burst
            for (let n = 1; n < count && e.parts.service.burst; n++) {
              shot = fire(w, e, currentGrid, spotters, legacyNavalAim, policy)
              if (!shot) break
              w.globals.shots.push(shot)
            }
          }
        }
      }
    }
    const shots = w.globals.shots
    let kept = 0
    for (const shot of shots) {
      // SUBT emits a bubble animation on global multiples of three,
      // including the impact tick.
      const trail = w.rules.strategy!.timing && w.rules.strategy!.weapons[shot.weapon]!.guidance
      if (trail?.trailerFrames && trail.trailerInterval && w.tick % trail.trailerInterval === 0) {
        // The bubble stays where the torpedo was at emission. It does
        // not turn with the current heading or vanish on detonation.
        const track = shot.pursuit
        if (track?.level)
          effect(
            w,
            'water:bubble',
            {
              x: Math.round(track.x / 256),
              y: Math.round(track.y / 256),
              waterX: track.x,
              waterY: track.y,
            },
            undefined,
            area,
          )
      }
      if (shot.pursuit) {
        const p = shot.pursuit
        const victim = shot.target ? w.get(shot.target) : undefined
        const speed = w.rules.weapons[shot.weapon]!.speed
        const guide = w.rules.strategy!.weapons[shot.weapon]!.guidance!
        const goal = victim ? (p.level ? waterPoint(w, victim) : airPoint(w, victim)) : undefined
        const track = p.level ? pursueTorpedo : pursue
        const result = track(p, goal, speed, guide, w.tick, w.rules.strategy!.missileRotVariation ?? 25)
        if (p.level) {
          if (
            p.x < -128 ||
            p.x >= w.rules.map.width * 256 - 128 ||
            p.y < -128 ||
            p.y >= w.rules.map.height * 256 - 128
          )
            continue
          if (p.age > 512) continue
        }
        shot.due = result === 'flying' ? Math.max(w.tick + 1, shot.due) : w.tick
        if (result === 'miss') shot.blast = { x: p.x, y: p.y, z: p.z }
      }
      if (shot.due > w.tick) shots[kept++] = shot
      else if (shot.wave) {
        if (pulse(w, shot, area)) shots[kept++] = shot
      } else {
        const meta = w.rules.strategy!.weapons[shot.weapon]!
        if (meta.suicide && !shot.deathExplosion && w.rules.strategy!.timing) {
          // Suicide kills the attacker. Only its DeathWeapon deals area
          // damage, centred on the attacker rather than on the target.
          const source = w.get(shot.source)
          if (source) injure(w, source, source.parts.health.hp, source.id, false, area, shot.weapon)
          continue
        }
        if (meta.effect === 'bite' || meta.effect === 'infest') {
          const jumper = w.get(shot.source)?.parts.service
          if (jumper?.leap?.due === shot.due) delete jumper.leap
          index = undefined
        }
        impact(w, shot, area)
        if (meta.effect === 'tractor') index = undefined
        const source = w.get(shot.source)
        if (source && !w.rules.strategy!.timing && tagged(w.rules, source.type, 'suicide'))
          injure(w, source, source.parts.health.hp, source.id)
      }
    }
    shots.length = kept
    // Anti-air hits on the last tick still count.
    for (const e of arriving) {
      if (!w.get(e.id)) continue
      const blast = missileBlast(w.rules, e)
      w.remove(e.id)
      impact(w, e.parts.missile!.shot, area, blast)
    }
    const survivors = w.roster()
    const cfg = w.rules.strategy!
    const healing = w.tick % cfg.selfHealDelay === 0
    for (const e of survivors) {
      if (!w.remains(survivors, e)) continue
      if (!e.owner) continue
      const c = e.parts.control
      if (c.links.length || c.overloadAt !== null) {
        if (!e.parts.service?.passengers.some((p) => p.gun?.captive)) overload(w, e)
        if (!w.get(e.id)) continue
      }
      if (healing) {
        const def = w.rules.units[e.type]!
        if (trained(w.rules, e, 'self_heal') || def.tags.includes('selfheal'))
          e.parts.health.hp = Math.min(
            def.hp,
            e.parts.health.hp + (cfg.selfHealAmount || Math.max(1, Math.floor(def.hp / 100))),
          )
      }
      if (c.controller !== null) {
        const owner = w.get(c.controller)
        // A chrono jump may take a captive outside its tether. Restore
        // normal distance checks when the pair are back within range.
        if (owner && distanceSquared(position(owner), position(e)) <= (32 * CELL) ** 2) delete c.warped
        else if (
          owner &&
          !c.warped &&
          (tagged(w.rules, owner.type, 'tether') ||
            service(owner).passengers.some(
              (p) => p.gun?.captive === e.id && tagged(w.rules, p.type, 'tether'),
            ))
        ) {
          // Mobile controllers can be separated from their captives.
          release(w, e)
        }
      }
    }
    disengage(w, true)
  }
}
