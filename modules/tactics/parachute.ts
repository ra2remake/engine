import { PARACHUTE_TICKS } from './model.js'

type Fall = { flightLevel?: number; parachuteMaxFallRate?: number }

// The locomotor accelerates by one lepton per tick down to the signed
// limit. Some low drops finish before reaching terminal velocity.
export function descentTicks(timing?: Fall) {
  if (!timing?.parachuteMaxFallRate) return PARACHUTE_TICKS
  const height = timing.flightLevel ?? 1500,
    cap = -timing.parachuteMaxFallRate
  if (height <= (cap * (cap + 1)) / 2) return Math.ceil((Math.sqrt(1 + 8 * height) - 1) / 2)
  return cap + Math.ceil((height - (cap * (cap + 1)) / 2) / cap)
}

export function parachuteHeight(timing: Fall | undefined, remaining: number) {
  const height = timing?.flightLevel ?? 1500
  if (!timing?.parachuteMaxFallRate)
    return Math.max(0, Math.round((height * remaining) / PARACHUTE_TICKS))
  const age = Math.max(0, descentTicks(timing) - remaining)
  const speed = Math.min(age, -timing.parachuteMaxFallRate)
  return Math.max(0, height - (speed * (speed + 1)) / 2 - (age - speed) * speed)
}
