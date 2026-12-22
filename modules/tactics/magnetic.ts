import { cosine, direction, sine, turn, turnScale } from './angles.js'
import type { Point } from './model.js'
import type { Service, Strategy } from './strategy.js'

type Course = NonNullable<NonNullable<Service['lift']>['course']>
type Controls = NonNullable<NonNullable<Strategy['timing']>['magnetic']>

// The beam swaps the target's locomotor (0x710203), without changing the
// hull or turret orientation. The private flight bearing tracks the landing
// cell. In particular weapon Damage is neither a speed nor a pulling force.
export function startPull(origin: Point, aim: Point, controls: Controls, height = 0): Course {
  const course: Course = {
    x: origin.x * 256,
    y: origin.y * 256,
    bearing: 0,
    remaining: 0,
    step: 0,
    speed: 0,
    height,
    wobble: 0,
    fall: 0,
    aim,
  }
  turn(course, aim.x * 256 - course.x, aim.y * 256 - course.y, controls.turnRate)
  course.remaining = 0
  return course
}

export function pulledCell(c: Pick<Course, 'x' | 'y'>) {
  return { x: Math.round(c.x / 256), y: Math.round(c.y / 256) }
}

// A broken link clears both reciprocal pointers immediately (0x70fee0).
// A moving victim then turns back towards the centre of its current cell.
// Only after that approach does the accelerated vertical fall start.
export function releasePull(c: Course, tick: number, jet: Controls) {
  if (c.released !== undefined) return
  c.released = tick
  c.aim = pulledCell(c)
  if (!c.speed) c.fall = 1
  else {
    c.wobble ||= 1
    turn(c, c.aim.x * 256 - c.x, c.aim.y * 256 - c.y, jet.turnRate)
  }
}

// At the start of each tick the previous turn timer has counted down
// once. Clearance looks ahead along that same interpolated direction.
export function pullFacing(c: Course) {
  return (direction(c) + (c.remaining ? c.step : 0)) & 65535
}

// Positions are absolute leptons, relative to the centre of cell (0,0).
// Called once per logical frame. Never advance this state while rendering.
export function advancePull(
  c: Course,
  jet: Controls,
  tick: number,
  clearance: number,
  width: number,
  height: number,
  overWater = false,
) {
  if (c.fall) {
    c.height = Math.max(0, c.height - 2 * jet.climb - (c.fall - 1))
    c.fall++
    return
  }
  if (c.released !== undefined) c.aim = pulledCell(c)
  const tx = c.aim.x * 256,
    ty = c.aim.y * 256,
    dx = tx - c.x,
    dy = ty - c.y
  const distance = Math.trunc(Math.hypot(dx, dy)),
    top = jet.speed
  let target = jet.height,
    goal = top
  if (c.wobble > 1) {
    // Sharp turns as the beam breaks have much lower goals (0x54c3ff,
    // 0x54c49b). At normal cruise the nose is almost aligned already.
    // The speed goal is chosen on issuing the turn, before the next
    // motion update. Its angle is an unsigned, rounded 8-bit direction.
    const error = Math.round(((c.remaining * c.step) & 65535) / 256) & 255
    if (distance < 2 * top) {
      target = Math.trunc(jet.height / 2)
      goal = Math.max(1, Math.trunc(top / (distance < top ? 8 : error > jet.turnRate ? 10 : 4)))
    } else if (distance < Math.trunc((50 * top) / jet.turnRate)) {
      target = Math.trunc((jet.height * 3) / 4)
      goal = Math.max(1, Math.trunc(top / (error > jet.turnRate * 5 ? 5 : 2)))
    }
  }
  // 0x54c511..0x54c53e keeps the full cruise height when aiming for
  // a water cell, including a forced release over water.
  if (overWater) target = jet.height
  if (c.wobble) {
    const phase = (2 * Math.PI * (jet.wobbles / 1000) * c.wobble) / 15
    target += Math.trunc(jet.deviation * sine(phase))
    c.wobble++
  }
  // The height gate at 0x54d4fd includes the current wobble. On a
  // forced release the destination is already in the same map cell.
  const moving = c.height >= Math.trunc(target / 2) + clearance || c.released !== undefined
  if (c.remaining) c.remaining--
  if (moving) {
    // The two comparisons are sequential. Braking can apply on the same
    // frame as acceleration (JumpjetLocomotionClass at 0x54d138).
    if (c.speed < goal) c.speed = Math.min(top, c.speed + jet.acceleration)
    if (c.speed > goal) c.speed = Math.max(0, c.speed - Math.trunc(jet.acceleration * 1.5))
    const theta = (16383 - ((direction(c) << 16) >> 16)) / turnScale
    c.x = Math.max(0, Math.min((width - 1) * 256, c.x + Math.floor(c.speed * cosine(theta))))
    c.y = Math.max(0, Math.min((height - 1) * 256, c.y + Math.floor(-c.speed * sine(theta))))
    // 0x54c163 checks after the horizontal update. Completion also breaks
    // the beam, leaving the former victim in the air for the whole drop.
    if ((c.x - tx) ** 2 + (c.y - ty) ** 2 < 400) {
      c.x = tx
      c.y = ty
      c.speed = 0
      c.released ??= tick
      c.fall = 1
    } else {
      turn(c, tx - c.x, ty - c.y, jet.turnRate)
    }
  } else c.speed = 0
  c.height = Math.max(
    0,
    c.height + Math.max(-jet.climb, Math.min(jet.climb, target + clearance - c.height)),
  )
  if (!c.wobble && c.height >= jet.height) c.wobble = 1
}
