import { planning } from './planning.js'
import { exploration, explore } from './visibility.js'
import { check } from '../../packages/contracts/data.js'
import type { Setup } from '../../packages/simulation/world.js'
import type { Rules, Tactics } from './model.js'
import { spawnUnit } from './model.js'
import { movement } from './movement.js'
import { combat } from './combat.js'
import {
  standardTriggers,
  battleTriggers,
  siteTriggers,
  triggerSystem,
  victory,
  battleVictory,
} from './triggers.js'

import { productionSettlement } from './production.js'
import { operations } from './operations.js'
import { battleCombat } from './battle-combat.js'
import { navigation } from './navigation.js'
import { initializeEconomy, occupationBenefits, startMining, tagged } from './base.js'
import { validate } from './validation.js'

export function tacticsSetup(
  content: { rules: Rules; lock: { simulationHash: string } },
  registry = content.rules.triggerFingerprint === siteTriggers.fingerprint
    ? siteTriggers
    : content.rules.strategy
      ? battleTriggers
      : standardTriggers,
): Setup<Tactics> {
  check(content.rules.triggerFingerprint === registry.fingerprint, 'TRIGGER_REGISTRY_MISMATCH')
  return {
    rules: content.rules,
    systems: content.rules.strategy
      ? [
          validate,
          planning,
          operations,
          navigation,
          battleCombat,
          triggerSystem(registry),
          productionSettlement,
          battleVictory,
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
        if (spawn.neutral && actor.parts.service) actor.parts.service.neutral = spawn.neutral
        if (
          w.rules.strategy &&
          tagged(w.rules, actor.type, 'miner') &&
          !tagged(w.rules, actor.type, 'worker')
        )
          startMining(actor)
      }
      if (w.rules.strategy)
        for (const e of w.entities()) {
          const d = w.rules.strategy.products[e.type]!
          if (e.owner && (d.initial || d.grants.length)) occupationBenefits(w, e, e.owner, true)
        }
      explore(w, 0)
    },
  }
}
