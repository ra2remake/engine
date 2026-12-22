import type { Service } from './strategy.js'
import { facing, type Point } from './model.js'

// DriveLocomotionClass uses two different 45-degree tracks. A pair
// consumes 7 steps per sample, then returns trunc(7*(1-gap/11))
// unused steps, where gap is the final Manhattan distance in leptons
// (0x4b159d and 0x4b1fd0). The first half keeps normal cell ownership.
export function bendTrack(diagonalExit: boolean) {
  return diagonalExit ? { steps: 55 * 7 + 3 - 163, threshold: -2 } : { steps: 57 * 7 - 227, threshold: 1 }
}

export function nextBend(heading: number, at: Point, end: Point) {
  const to = facing(at, end)
  if (Math.abs(heading - to) !== 1 && Math.abs(heading - to) !== 7) return
  return { from: heading, to, second: false }
}

// The hull begins turning before it enters the second cell. Keep the
// turret free to track a target and leave the path reservations intact.
export function bendHull(turn: NonNullable<Service['driveTurn']>, progress: number) {
  const sign = (turn.to - turn.from + 8) % 8 === 1 ? 1 : -1
  const phase = progress + (turn.second ? 1 : 0)
  const offset = Math.round(Math.max(0, Math.min(1, phase - 0.5)) * 32)
  return (turn.from * 32 + sign * offset + 256) % 256
}
