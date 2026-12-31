import { refreshSensors } from './detection.js'
import { infantryOffset } from './walking.js'
import { infantryPost } from './garrison.js'
import { legacyPlanning, planning } from './planning.js'
import { exploration, explore } from './visibility.js'
import { check } from '../../packages/contracts/data.js'
import type { Setup } from '../../packages/simulation/world.js'
import type { Rules, Tactics } from './model.js'
import { spawnUnit, terrainSpeed } from './model.js'
import { movement } from './movement.js'
import { combat } from './combat.js'
import {
  standardTriggers,
  battleTriggers,
  siteTriggers,
  triggerSystem,
  victory,
  battleVictory,
  legacyBattleVictory,
} from './triggers.js'

import { productionSettlement } from './production.js'
import { operations } from './operations.js'
import { battleCombat } from './battle-combat.js'
import { navigation } from './navigation.js'
import {
  building,
  initializeEconomy,
  occupationBenefits,
  assignMiner,
  tagged,
  occupiedCells,
  pointKey,
  surface,
} from './base.js'
import { validate } from './validation.js'

// Each entry marks the first rule absent from that generation of replays.
// Keep the original three boolean arguments working for older tools.
export const tacticsRevisions = [
  'navalAim',
  'minerTraffic',
  'persistentWalls',
  'airPriority',
  'bonusPricing',
  'workerSteps',
  'infantryShifts',
  'combatSight',
] as const

export function tacticsSetup(
  content: { rules: Rules; lock: { simulationHash: string } },
  registry = content.rules.triggerFingerprint === siteTriggers.fingerprint
    ? siteTriggers
    : content.rules.strategy
      ? battleTriggers
      : standardTriggers,
  before: boolean | (typeof tacticsRevisions)[number] = false,
  legacyMiners = before === true || before === 'navalAim' || before === 'minerTraffic',
  legacyWalls = legacyMiners || before === 'persistentWalls',
): Setup<Tactics> & { bonusPricing: boolean } {
  check(content.rules.triggerFingerprint === registry.fingerprint, 'TRIGGER_REGISTRY_MISMATCH')
  const legacyNavalAim = before === true || before === 'navalAim'
  const legacyAirTargets = legacyWalls || before === 'airPriority'
  const legacyBonusPrice = legacyAirTargets || before === 'bonusPricing'
  // Land-only rules have no moving naval gun. Their existing saves,
  // live sessions and films can retain exactly the same identity.
  const navalAim =
    !legacyNavalAim &&
    Object.entries(content.rules.strategy?.products ?? {}).some(
      ([id, d]) => d.group === 'naval' && content.rules.units[id]!.tags.includes('opportunity'),
    )
  // Trucks with timed turns can keep mirroring a peer's detour. Preserve
  // the simulation identity of simple, untimed gathering rules.
  const minerTraffic =
    !legacyMiners &&
    !!content.rules.strategy?.timing &&
    Object.values(content.rules.strategy.products).some((d) => d.group === 'vehicle' && d.storage > 0)
  // Keep the original objectives of the standalone, untimed demo rules.
  const persistentWalls =
    !legacyWalls &&
    !!content.rules.strategy?.timing &&
    Object.values(content.rules.units).some((u) => u.tags.includes('wall'))
  const preferAir =
    !legacyAirTargets &&
    !!content.rules.strategy?.timing &&
    Object.values(content.rules.strategy.weapons).some((gun) => gun.air)
  const bonusPricing =
    !legacyBonusPrice &&
    !!content.rules.strategy?.timing &&
    Object.values(content.rules.strategy.products).some((d) => d.bonus)
  const workerSteps =
    !legacyBonusPrice &&
    before !== 'workerSteps' &&
    !!content.rules.strategy?.timing?.slaveMiner &&
    Object.values(content.rules.units).some((u) => u.tags.includes('worker'))
  const infantryShifts =
    (before === false || before === 'combatSight') &&
    !legacyWalls &&
    !!content.rules.strategy?.timing &&
    Object.values(content.rules.strategy.products).some((d) => d.group === 'infantry')
  const targeting = {
    preferAir,
    combatSight: !legacyWalls && before === false && !!content.rules.strategy?.timing,
  }
  return {
    bonusPricing,
    rules: content.rules,
    systems: content.rules.strategy
      ? [
          validate,
          bonusPricing ? planning : legacyPlanning,
          operations(targeting, workerSteps),
          navigation(minerTraffic, infantryShifts),
          battleCombat(!navalAim, targeting),
          triggerSystem(registry),
          productionSettlement,
          persistentWalls ? battleVictory : legacyBattleVictory,
          ...(content.rules.map.match?.fogOfWar === false ? [exploration] : []),
        ]
      : [validate, movement, combat, triggerSystem(registry), victory],
    contentHash: content.lock.simulationHash,
    globals: () => ({ scores: {}, flags: {}, shots: [], winners: [], triggers: {} }),
    initialize(w) {
      const { map } = w.rules
      for (const p of map.players) w.globals.scores[p] = 0
      for (const t of map.triggers) w.globals.triggers[t.id] = { enabled: t.enabled, count: 0 }
      if (w.rules.strategy) initializeEconomy(w)
      for (const spawn of map.spawns) {
        const actor = spawnUnit(w, spawn)
        const strategy = w.rules.strategy
        if (
          strategy?.timing &&
          (spawn.mission === 'Guard' || spawn.mission === 'Area Guard' || spawn.mission === 'Move') &&
          actor.parts.service
        ) {
          const d = strategy.products[actor.type]!,
            s = actor.parts.service
          // The mission test precedes the independent 45-frame target
          // scan on each tick. A tie waits for the next guard test.
          const tower = building(d),
            patrol = s.guard === true
          const rate = patrol
            ? strategy.timing.areaGuardRate
            : tower
              ? strategy.timing.guardAARate
              : d.hoverAttack
                ? strategy.timing.guardMissionRate
                : undefined
          if (rate && w.rules.units[actor.type]!.weapons.length && !infantryPost(w.rules, actor.type)) {
            let pulse = w.tick + Number(spawn.mission === 'Move')
            while (pulse <= s.scanAfter) pulse += rate + w.random.below('guard:mission', patrol ? 5 : 3)
            s.guardAt = pulse
            const watch = tower && d.turretRate && w.rules.units[actor.type]!.tags.includes('antiair')
            if ((tower && !watch) || patrol) s.scanAfter = pulse
          }
        }
        if (
          strategy?.timing &&
          strategy.products[actor.type]!.group === 'infantry' &&
          w.rules.units[actor.type]!.movement !== 'air' &&
          !tagged(w.rules, actor.type, 'chronojump')
        )
          actor.parts.service!.walk = {
            ...infantryOffset(spawn.subcell ?? 0),
            slot: spawn.subcell ?? 0,
            wait: true,
          }
        if (spawn.neutral && actor.parts.service) actor.parts.service.neutral = spawn.neutral
        // Mission aircraft wait on the ground until given a flight order.
        // Factory deliveries and carrier wings have separate launch state.
        if (
          w.rules.strategy?.timing &&
          actor.parts.service &&
          ((spawn.mission && strategy!.products[actor.type]!.jumpjet) ||
            tagged(w.rules, actor.type, 'airport-bound') ||
            tagged(w.rules, actor.type, 'carrier-plane'))
        )
          actor.parts.service.parked = true
        if (
          w.rules.strategy &&
          spawn.mission !== 'Sleep' &&
          tagged(w.rules, actor.type, 'miner') &&
          !tagged(w.rules, actor.type, 'worker')
        )
          assignMiner(w, actor)
      }
      if (w.rules.strategy)
        for (const e of w.entities()) {
          const d = w.rules.strategy.products[e.type]!
          const s = e.parts.service!
          if (
            s.parked &&
            d.jumpjet &&
            tagged(w.rules, e.type, 'transport') &&
            (!terrainSpeed(surface(w), 'track', e.parts.position) ||
              occupiedCells(w, e.id).has(pointKey(w, e.parts.position)))
          ) {
            // A mission can start over water or over an occupied pad.
            s.parked = false
            s.flight = { height: d.jumpjet.height, speed: 0, launch: 1 }
          }
          // An assigned house alone does not start an oil derrick.
          if (e.owner && (d.initial || d.grants.length) && !(d.needsEngineer && d.income))
            occupationBenefits(w, e, e.owner, true)
        }
      refreshSensors(w, true)
      explore(w, 0)
    },
  }
}
