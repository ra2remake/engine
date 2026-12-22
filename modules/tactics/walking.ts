import { angle, cosine, sine } from './angles.js'
import type { Point } from './model.js'

// The map uses the centre for slot 1. A walker moves between three
// quarter-cell standing positions, keeping its current slot if possible.
export function infantryOffset(slot: number): Point {
  return slot < 2 ? { x: 0, y: 0 } : { x: slot === 3 ? -64 : 64, y: slot === 2 ? -64 : 64 }
}

// An infantryman ordered to sabotage walks one last step into the
// building before the timer starts. The blocked cell stays reserved for
// the building, so use the walker only for the traversal time.
export function entryDuration(from: Point, center: Point, speed: number) {
  const next = { x: Math.sign(center.x - from.x), y: Math.sign(center.y - from.y) }
  const walk = { x: 0, y: 0, slot: 0, wait: true }
  let ticks = 1
  // At one lepton per tick a diagonal would truncate both components to zero.
  const stride = Math.max(next.x && next.y ? 2 : 1, Math.trunc(speed / 100))
  while (!walkStep(walk, { x: 0, y: 0 }, next, stride)) ticks++
  return ticks
}

export interface Walk extends Point {
  slot: number
  wait: boolean
  shift?: true
}

export function standingPoint(cell: Point, offset: Point) {
  return { x: cell.x + offset.x / 256, y: cell.y + offset.y / 256 }
}

// Coordinates are offsets from the booked cell, not accumulated time.
// Each component is truncated after adding it to a positive map coordinate.
// A move within 16 integer leptons of its target snaps on the next step.
export function walkStep(walk: Walk, from: Point, next: Point, speed: number) {
  if (walk.wait) {
    walk.wait = false
    return false
  }
  const slot = infantryOffset(walk.slot)
  const x = (next.x - from.x) * 256 + slot.x - walk.x
  const y = (next.y - from.y) * 256 + slot.y - walk.y
  const distance = x * x + y * y
  if (distance < 17 ** 2 || distance <= speed * speed) {
    walk.x = slot.x
    walk.y = slot.y
    walk.wait = true
    return true
  }
  const radians = angle(y, x)
  walk.x += Math.floor(speed * cosine(radians))
  walk.y += Math.floor(speed * sine(radians))
  return false
}
