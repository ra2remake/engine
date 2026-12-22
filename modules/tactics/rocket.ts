import type { RocketFlight } from './trajectory.js'
import { angle, cosine, sine, turn as face, direction } from './angles.js'

// Distances in this profile are in leptons. Pitch is a percentage of a
// right angle, turn is in milliradians, rotation in 1/256 of a full turn.
export interface RocketCourse {
  pitch: number
  initialPitch?: number
  pause?: number
  turn: number
  rotation: number
  body: number
  lazy: boolean
  forward: number
  secondForward: number
  lateral: number
  height: number
  raise: number
}

interface Step {
  x: number
  y: number
  z: number
  pitch: number
  heading: number
}

/** The launcher and the gallery both show Pause, Tilt and powered flight. */
export function rocketStep(
  track: readonly Step[],
  rail: RocketCourse,
  preparation: number,
  time: number,
) {
  const point = track[Math.max(0, Math.min(track.length - 1, Math.floor(time - preparation)))]!
  if (time >= preparation) return point
  const pause = rail.pause ?? 0
  const fraction = Math.max(0, (time - pause) / Math.max(1, preparation - pause))
  const pitch = (rail.initialPitch ?? rail.pitch) / 100
  const lift = point.z - Math.max(0, rail.raise - 1)
  return {
    ...point,
    z: lift + Math.trunc((point.z - lift) * fraction),
    pitch: pitch + (point.pitch - pitch) * fraction,
  }
}

const quarter = Math.PI / 2
const turn = Math.PI / 128
const clamp = (n: number, limit: number) => Math.max(-limit, Math.min(limit, n))
export function nosePosition(last: Step, body: number) {
  const bearing = (last.heading - 64) * turn
  const pitch = last.pitch * quarter
  const length = Math.trunc(body * Math.cos(pitch))
  return {
    x: last.x + Math.floor(length * cosine(bearing)),
    y: last.y - Math.ceil(length * sine(-bearing)),
    z: Math.trunc(last.z + body * Math.sin(pitch)),
  }
}

// Keep the cache out of saves. All inputs needed to reproduce a path are
// the launch heading, rail, target displacement, speed and immutable rules.
const cache = new WeakMap<RocketFlight, Map<string, readonly Step[] | undefined>>()

export function rocketPath(
  flight: RocketFlight,
  speed: number,
  dx: number,
  dy: number,
  heading: number,
  second: boolean,
  targetHeight = 0,
) {
  if (!flight.course) return
  let paths = cache.get(flight)
  if (!paths) cache.set(flight, (paths = new Map()))
  const key = [speed, dx, dy, heading, +second, targetHeight].join(',')
  if (paths.has(key)) return paths.get(key)
  const path = trace(flight.course, flight, speed, dx * 256, dy * 256, heading, second, targetHeight)
  if (paths.size >= 128) paths.clear()
  paths.set(key, path)
  return path
}

// Only accept a rail trajectory that stays on the battlefield and
// reaches the intended cell. A bad turn falls back to a bounded arc.
export function safeCourse(
  path: readonly Step[],
  from: { x: number; y: number },
  map: { width: number; height: number },
  dx: number,
  dy: number,
  body: number,
) {
  const last = path.at(-1)
  if (!last) return false
  const tip = nosePosition(last, body)
  if ((tip.x - dx * 256) ** 2 + (tip.y - dy * 256) ** 2 > 128 ** 2) return false
  const left = (-from.x - 0.5) * 256,
    right = left + map.width * 256
  const top = (-from.y - 0.5) * 256,
    bottom = top + map.height * 256
  return path.every((p) => p.x >= left && p.x < right && p.y >= top && p.y < bottom)
}

function trace(
  c: RocketCourse,
  flight: RocketFlight,
  speed: number,
  tx: number,
  ty: number,
  heading: number,
  second: boolean,
  targetHeight: number,
) {
  let yaw = (heading - 64) * turn
  const steeringAngle = { bearing: heading * 256, step: 0, remaining: 0 }
  const lateral = second ? c.lateral : -c.lateral
  const forward = c.forward + (second ? c.secondForward : 0)
  // A submerged launch point is shifted equally along both map
  // axes before the second tube offset. BSUB.SecondaryFireFLH
  // (0,0,-40) starts at (-40,-40,-30) on a flat water tile.
  const depth = Math.min(0, c.height)
  let x = depth + Math.trunc(forward * cosine(yaw) - lateral * sine(yaw))
  let y = depth + Math.trunc(forward * sine(yaw) + lateral * cosine(yaw))
  // Airborne spawns in the ground lanes start ten leptons above FLH.
  let z = c.height + Math.max(0, c.raise - 1) + 10
  const initial = (c.pitch * quarter) / 100
  let pitch = initial
  let level = 0
  let diving = false
  const path: Step[] = []
  // Bound work for modded speeds, impossible curves or excessively high
  // launch parameters. The caller retains the general flight-time model.
  for (let frame = 1; frame <= 1024; frame++) {
    path.push({ x, y, z, pitch: pitch / quarter, heading: (yaw / turn + 320) % 256 })
    const u = tx - x,
      v = ty - y
    const steering = level && !diving
    const distance = Math.sqrt(u * u + v * v)
    if (!level) {
      if (z * 100 >= flight.altitude) level = Math.max(1, Math.floor(distance))
    } else {
      // The tip reaches the target plane before the body does. On the
      // sweeping trajectory the pitch blends toward the target all the way.
      if ((c.lazy || diving) && (z <= 0 || Math.trunc(z + c.body * Math.sin(pitch)) <= targetHeight))
        return path
      const aim = angle(targetHeight - z, distance)
      if (c.lazy) {
        const remaining = Math.min(1, Math.floor(distance) / level)
        pitch = initial * remaining + aim * (1 - remaining)
      } else if (!diving) {
        pitch = Math.max(0, pitch - c.turn / 1000)
        if (Math.floor(distance) <= z - targetHeight) diving = true
      } else pitch += clamp(aim - pitch, c.turn / 1000)
      // A ship can launch away from its target. Steering only starts after
      // the initial climb, and the hull stays free to move after release.
      if (steering && c.rotation) face(steeringAngle, u, v, c.rotation)
    }
    const velocity = Math.floor(Math.min(speed, frame * flight.acceleration) / 100)
    // Pitch is continuous in radians. Quantising it to a hull direction
    // first can drop a full lepton (51*cos(0.7) is just above 39) and
    // shift the splash circle across a foundation cell.
    const horizontal = Math.trunc(velocity * Math.cos(pitch))
    x += Math.floor(horizontal * cosine(yaw))
    y -= Math.ceil(horizontal * sine(-yaw))
    z = Math.trunc(z + velocity * Math.sin(pitch))
    // The ship's missiles use the same timed FacingClass turn as
    // aircraft. Interpolate first, then reacquire from that angle.
    if (steeringAngle.remaining) steeringAngle.remaining--
    yaw = ((direction(steeringAngle) - 16384) * Math.PI) / 32768
  }
  return undefined
}
