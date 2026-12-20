import type { ReadActor, ReadRules } from './model.js'

/** Fixed-point speeds in map units per tick. A rocket first accelerates
 * then cruises at its maximum speed. Its ascent and descent add path length.
 * All decisions about impact time are made once, when the weapon fires.
 */
export interface RocketFlight {
  acceleration: number
  altitude: number
}

export function flightTicks(distanceSquared: number, speed: number, flight?: RocketFlight) {
  if (!speed) return 0
  if (!flight) return Math.ceil(Math.sqrt(distanceSquared) / speed)
  const distance = Math.sqrt(distanceSquared + 4 * flight.altitude ** 2)
  // Velocity increases before each move. The first N distances therefore
  // sum to acceleration * N * (N+1) / 2, followed by full-speed ticks.
  const boost = Math.floor(speed / flight.acceleration)
  const ascent = (flight.acceleration * boost * (boost + 1)) / 2
  if (distance <= ascent) return Math.ceil(Math.sqrt(0.25 + (2 * distance) / flight.acceleration) - 0.5)
  return boost + Math.ceil((distance - ascent) / speed)
}

/** Continuous interpolation for the viewer, normalized to the scheduled hit. */
export function flightFraction(ticks: number, duration: number, speed: number, flight: RocketFlight) {
  const boost = Math.floor(speed / flight.acceleration)
  const travel = (t: number) => {
    const n = Math.min(t, boost)
    return (flight.acceleration * n * (n + 1)) / 2 + speed * (t - n)
  }
  return travel(ticks) / travel(duration)
}

export function missilePosition(rules: ReadRules, e: ReadActor, tick: number) {
  const { from, shot, launch } = e.parts.missile!
  const time = Math.max(0, Math.min(tick, shot.due) - launch),
    duration = shot.due - launch
  const flight = rules.strategy!.weapons[shot.weapon]!.flight
  const t = time / duration
  const progress = flight
    ? flightFraction(time, duration, rules.weapons[shot.weapon]!.speed, flight)
    : t * t * (3 - 2 * t)
  return {
    x: from.x + (shot.x - from.x) * progress,
    y: from.y + (shot.y - from.y) * progress,
    progress,
  }
}
