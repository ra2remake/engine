import type { Strategy } from './strategy.js'

// Westwood rules use 256 leptons per cell. The simulation stores 100
// subunits per lepton. Apply the original integer conversion before scaling.
export function speedLeptons(speed: number) {
  return Math.min(255, Math.max(0, Math.floor((speed * 256) / 100)))
}

export function travelSpeed(speed: number, steps = 256) {
  return Math.round((speedLeptons(speed) * 25600) / steps)
}

/** Convert track entries into the XY displacement of the visible chassis. */
export function travelPermille(credit: number, cost: number) {
  return Math.min(1000, Math.floor((credit * 1000) / cost))
}

// ChronoMinimumDelay is a lower bound even with ChronoRangeMinimum=0.
export function chronoRecovery(
  cfg: Pick<
    Strategy,
    'chronoTrigger' | 'chronoThreshold' | 'chronoMinimum' | 'chronoDistance' | 'chronoDelayPercent'
  >,
  leptons: number,
) {
  const delay =
    cfg.chronoTrigger && leptons >= cfg.chronoThreshold
      ? Math.max(cfg.chronoMinimum, Math.floor(leptons / cfg.chronoDistance))
      : cfg.chronoMinimum
  return Math.round((delay * (cfg.chronoDelayPercent ?? 100)) / 100)
}

// Convert native minutes once, at the import boundary.
export function minuteTicks(minutes: number) {
  return Math.round(minutes * 900)
}

// The final image is already the finished building. Exclude shadows and
// use the same integer timer in both directions (Building mission 18).
export function constructionDelay(ticks: number, images: number) {
  // With a zero countdown the mission completes on the next update.
  const frameTime = Math.floor(ticks / images)
  return Math.max(1, (images - 1) * frameTime)
}

// Selling spends two additional ticks before reversing the make strip.
export function saleDelay(ticks: number, images: number) {
  return 2 + constructionDelay(ticks, images)
}

export interface FactoryTiming {
  ticks: number
  stages: number
  coefficient: number
}

// The game advances the clock first, then divides the outstanding cost
// by the number of remaining stages. Truncation leaves one extra credit
// for each of the last few payments. The final stage only marks readiness.
export function stagePayment(cost: number, completed: number, stages: number) {
  const payments = Math.max(1, stages - 1)
  const base = Math.floor(cost / payments)
  const extra = Math.max(0, completed - (payments - (cost % payments)))
  return Math.min(cost, completed * base + extra)
}

// BuildSpeed is in hundredths of a game minute per 1000 credits.
// Keep the two integer game stages and use the configured decimal
// exactly. A one-tick rounding bias can cost an entire 54-step cycle.
export function factoryTiming(
  cost: number,
  buildSpeed: number,
  buildTimePercent: number,
  coefficient: number,
  stages: number,
): FactoryTiming {
  const base = Math.floor((cost * buildSpeed * 9) / 1000)
  return { ticks: Math.floor((base * buildTimePercent) / 100), stages, coefficient }
}

// The delay is a byte, with a minimum of one tick per progress step.
// Each additional factory discounts the previous integer time.
export function stageDelay(timing: FactoryTiming, power = 100, factories = 1, multipleFactory = 100) {
  let ticks = Math.floor((timing.ticks * 100) / power)
  for (let i = 1; i < factories && ticks && multipleFactory < 100; i++)
    ticks = Math.floor((ticks * multipleFactory) / 100)
  return Math.min(255, Math.max(1, Math.floor((ticks * timing.coefficient) / timing.stages)))
}
