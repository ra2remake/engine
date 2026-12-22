import type { GameWorld, Spool, Unit } from './model.js'
import type { DeepReadonly } from '../../packages/contracts/data.js'

type Gun = { heat: number; spool?: Spool }
type MultiStage = DeepReadonly<Unit>

// 0x70DE70 checks the PREVIOUS count on spin-up. The shot for this
// mission check was selected before the stage counter was advanced.
// On spin-down (0x70E000) it checks the reduced count. Both directions
// change at most one stage per check, even with a very large rate.
export function spin(
  gun: Gun,
  unit: MultiStage,
  elite: boolean,
  active: boolean,
  tick: number,
  next: number,
) {
  const levels = (elite && unit.eliteThresholds) || unit.thresholds
  const before = gun.heat
  const prior = gun.spool
  let stage = prior?.stage ?? 0
  const elapsed = prior ? Math.min(16, Math.max(1, tick - prior.at)) : 1
  if (active) {
    if (before < levels.at(-1)!) gun.heat += unit.rateUp * (prior?.active ? Math.min(elapsed, 2) : 1)
    if (stage + 1 < levels.length && before >= levels[stage]!) stage++
  } else {
    gun.heat = unit.rateDown ? Math.max(0, before - unit.rateDown * elapsed) : 0
    if (stage && gun.heat < levels[stage - 1]!) stage--
  }
  if (!active && !stage && !gun.heat) delete gun.spool
  else gun.spool = { stage, at: tick, next, active }
}

// The vehicle updates each tick, even while rotating. A defense uses
// its Attack mission (1-2 ticks) and then its Guard cadence (14-16).
export function cycleGun(
  w: GameWorld,
  gun: Gun,
  unit: MultiStage,
  elite: boolean,
  active: boolean,
  tower: boolean,
) {
  if (!unit.thresholds.length) return true
  if (!w.rules.strategy?.timing) {
    gun.heat = active
      ? Math.min(unit.thresholds.at(-1)!, gun.heat + unit.rateUp)
      : unit.rateDown
        ? Math.max(0, gun.heat - unit.rateDown)
        : 0
    return true
  }
  if (!active && !gun.spool && !gun.heat) return true
  if (gun.spool && w.tick < gun.spool.next && (!active || gun.spool.active)) return false
  const delay = tower
    ? active
      ? 1 + w.random.below('gattling:attack', 2)
      : (w.rules.strategy.timing.guardAARate ?? 14) + w.random.below('guard:mission', 3)
    : 1
  spin(gun, unit, elite, active, w.tick, w.tick + delay)
  return true
}

export function heatLimit(unit: MultiStage, native: boolean) {
  const ceiling = Math.max(unit.thresholds.at(-1) ?? 0, unit.eliteThresholds?.at(-1) ?? 0)
  return native && ceiling ? ceiling + unit.rateUp * 2 - 1 : ceiling
}
