import { bankOffset } from './flight.js'
import type { Point, ReadActor, ReadRules, GameWorld } from './model.js'
import { rocketPath, rocketStep, nosePosition, type RocketCourse } from './rocket.js'
import type { Product, Armament, Service } from './strategy.js'
import { angle, cosine, sine, turnScale } from './angles.js'

// A wave advances by 0.05 of the firing line on each logic frame.
// All traversed cells remain active until the tail reaches the target.
// Sample the fixed 20 steps instead of accumulating floating point error.
export const SONIC_FRAMES = 22
export function sonicCells(from: Point, to: Point, age: number) {
  const cells: Point[] = []
  let x = from.x,
    y = from.y
  for (let i = 1; i <= Math.min(age + 1, 20); i++) {
    const nextX = from.x + Math.round(((to.x - from.x) * i) / 20)
    const nextY = from.y + Math.round(((to.y - from.y) * i) / 20)
    if (nextX === x && nextY === y) continue
    x = nextX
    y = nextY
    cells.push({ x, y })
  }
  return cells
}
export function sonicArrival(from: Point, to: Point) {
  const dist = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y))
  return dist ? 19 - Math.floor(10 / dist) : 0
}

/** The launch rule for ROT=0 uses distance in leptons and 1.2 times
 * gravity. Apply the entire 6/5 factor before taking the integer root. */
export function ballisticSpeed(distance: number, gravity: number) {
  return Math.floor(Math.sqrt((Math.abs(distance) * gravity * 6) / 5))
}

function root(value: number) {
  return Math.sqrt(Math.max(0, value))
}

export function leptonDistance(x: number, y: number, z = 0) {
  return Math.floor(Math.sqrt(x * x + y * y + z * z))
}

// Compare mobile weapon reach in whole leptons.
export function movingDistance(from: Point, to: Point, byCell: boolean) {
  const x = (to.x - (byCell ? Math.floor(from.x + 0.5) : from.x)) * 256
  const y = (to.y - (byCell ? Math.floor(from.y + 0.5) : from.y)) * 256
  return leptonDistance(x, y) * 100
}

/** Offset from the middle of a building's first cell. Aim from the
 * foundation centre, then rotate the FLH about the sprite's pivot.
 * Native pixels are 60x30 per isometric tile, with 256 leptons per side.
 */
export type Mount = Pick<Product, 'width' | 'height' | 'turretAnimX' | 'turretAnimY' | 'muzzle'>
function pivot(dx: number, dy: number, product: Mount) {
  const x = product.turretAnimX ?? 0,
    y = product.turretAnimY ?? 0
  const u = Math.trunc(((2 * y + x) * 256) / 60),
    v = Math.trunc(((2 * y - x) * 256) / 60)
  const direction = angle(dy - v - 128 * (product.height - 1), dx - u - 128 * (product.width - 1))
  return { u, v, direction }
}

// The first check follows target acquisition, then every second frame.
// A one-step residual bearing error is already inside the firing cone.
export function turnTower(dx: number, dy: number, d: Mount, rate: number, current = 0) {
  const { direction } = pivot(dx, dy, d)
  const bearing = Math.trunc((direction + Math.PI / 2) * turnScale) & 65535
  const delta = ((bearing - current + 98304) & 65535) - 32768
  const duration = Math.trunc(Math.abs(delta) / (rate * 256))
  const step = duration ? Math.trunc(delta / duration) : 0
  const delay = 1 + 2 * Math.ceil(Math.max(0, duration - Number(rate === 1)) / 2)
  return { bearing, duration, step, delay }
}

export function turretMuzzle(dx: number, dy: number, product: Mount) {
  const { u, v, direction } = pivot(dx, dy, product)
  const facing = (Math.round((direction * 16) / Math.PI) + 8) & 31
  const turn = ((8 - facing) * Math.PI) / 16
  const c = cosine(turn),
    s = sine(turn)
  const { forward = 0, lateral = 0 } = product.muzzle ?? {}
  return {
    x: u - 128 + Math.trunc(forward * c - lateral * s),
    y: v - 128 - Math.trunc(forward * s + lateral * c),
  }
}

// The low-arc solver indexes a square-root table using the first 13
// fraction bits. The resolution also matters for the sign of the pitch.
const input = new Float32Array(1)
const bits = new Uint32Array(input.buffer)
function shellRoot(x: number) {
  input[0] = x
  bits[0] = bits[0]! & 0xfffffc00
  return Math.fround(Math.sqrt(input[0]!))
}

function shellPitch(distance: number, height: number, gravity: number, speed: number) {
  const square = speed * speed
  function inclination(d: number) {
    const disc = square * square - gravity * (gravity * d * d - 2 * height * square)
    if (height < 0 || disc < 0) return Math.PI / 4
    const horizontal2 =
      (square + gravity * height + shellRoot(disc)) / (2 * (1 + (height * height) / (d * d)))
    const ratio = Math.min(2048, Math.floor((shellRoot(horizontal2) * 2048) / speed))
    return Math.PI / 2 - Math.asin(ratio / 2048)
  }
  const pitch = inclination(distance)
  // 0x48a939: look one lepton farther at the SAME speed. Two equal
  // quantized angles yield an upward shot, even at a lower target.
  return height > 0 && inclination(distance + 1) < pitch ? -pitch : pitch
}

// Remaining displacement to the original aim, in leptons. A contact
// shortens the flight without recalculating the velocity for a new aim.
export type ShellContact = (x: number, y: number, z: number) => boolean

/** Low-angle shell on a firing lane. All inputs are in leptons,
 * except for range (simulation subunits). The engine recomputes the
 * launch speed for non-turning arcing rounds, including the Grand Cannon.
 * Speed in the INI is not their velocity along the ground.
 */
export function shellTrajectory(
  range: number,
  muzzle: Product['muzzle'],
  gravity: number,
  targetHeight = 0,
) {
  return shellFlight(
    range / 100 - (muzzle?.forward ?? 0),
    muzzle?.lateral ?? 0,
    (muzzle?.height ?? 0) - targetHeight,
    gravity,
  )
}

export function shellFlight(
  x: number,
  y: number,
  height: number,
  gravity: number,
  contact?: ShellContact,
) {
  const distance = Math.max(1, Math.floor(Math.sqrt(x * x + y * y)))
  const speed = Math.max(1, ballisticSpeed(distance, gravity))
  const pitch = shellPitch(distance, height, gravity, speed)
  const yaw = -angle(y, x)
  const horizontal = speed * cosine(pitch)
  const vx = Math.floor(horizontal * cosine(yaw)),
    vy = Math.floor(-horizontal * sine(yaw))
  let vertical = speed * sine(pitch)
  let z = height
  // First step on the firing frame. The occupied tile includes its
  // lower edges and excludes the upper ones. A shell missing it can
  // pass below ground on the last move, then detonates at the next check.
  let ticks = 0
  const travel = Math.ceil(distance / Math.max(1, Math.floor(horizontal))) + 1
  // When the map supplies the ground plane a high shot can pass the
  // target entirely. Allow time for the descent beyond the target.
  const limit = contact
    ? travel +
      Math.ceil(
        (Math.abs(vertical) + root(vertical ** 2 + 2 * gravity * (Math.max(0, height) + 416))) / gravity,
      ) +
      1
    : travel
  for (; ticks < limit; ticks++) {
    if (!contact && z < 0 && vertical <= 0) break
    vertical -= gravity
    z = Math.trunc(z + vertical)
    x -= vx
    y -= vy
    if (contact ? contact(x, y, z) : x <= 128 && x > -128 && y <= 128 && y > -128) break
  }
  // Height of the parabola relative to the straight line joining the
  // muzzle and the target. Pass it to the renderer in whole leptons.
  const arcHeight = Math.round((gravity * (distance / Math.max(1, horizontal)) ** 2) / 8)
  return { speed, ticks, arcHeight }
}

/** Fixed-point speeds in map units per tick. A rocket first accelerates
 * then cruises at its maximum speed. Its ascent and descent add path length.
 * All decisions about impact time are made once, when the weapon fires.
 */
export interface RocketFlight {
  acceleration: number
  altitude: number
  course?: RocketCourse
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

function course(rules: ReadRules, e: ReadActor, rise = 0) {
  const { from, shot, heading, second, offset, targetHeight } = e.parts.missile!
  const flight = rules.strategy!.weapons[shot.weapon]!.flight
  if (!flight?.course || heading === undefined) return
  return rocketPath(
    flight,
    rules.weapons[shot.weapon]!.speed,
    shot.x - from.x + (offset?.x ?? 0) / 2,
    shot.y - from.y + (offset?.y ?? 0) / 2,
    heading,
    !!second,
    (targetHeight ?? 0) + rise,
  )
}

/** Include progress toward the next cell when testing a bomb release.
 * Other locomotors use the grid's discrete reservation and range rules. */
export function airbornePosition(e: ReadActor, w?: GameWorld) {
  if (e.parts.missile && w) {
    const p = missilePosition(w.rules, e, w.tick)
    return { x: Math.round(p.x * 256), y: Math.round(p.y * 256), z: p.lift ?? 0 }
  }
  const pull = e.parts.service?.lift?.course
  if (pull) return { x: pull.x, y: pull.y, z: pull.height }
  const course =
    e.parts.service?.wing?.course ??
    e.parts.service?.sortie?.course ??
    e.parts.service?.flight?.fighter ??
    e.parts.service?.flight?.disc
  if (course) return { x: course.x, y: course.y, z: e.parts.service!.flight!.height }
  // haltForAttack releases the route reservation, but keeps the flown
  // fraction of the stride until a new course takes over.
  const { position: p, motor, service } = e.parts
  const next = service?.halt?.to ?? motor.next
  const credit = service?.halt?.credit ?? motor.credit
  const scale = next && next.x !== p.x && next.y !== p.y ? 36204 : 25600
  const distance = Math.trunc((credit * 256) / scale)
  const offset = e.parts.service?.flight?.origin
  return {
    x:
      p.x * 256 +
      (next ? next.x - p.x : 0) * distance +
      (offset ? Math.round((offset.x * (256 - distance)) / 256) : 0),
    y:
      p.y * 256 +
      (next ? next.y - p.y : 0) * distance +
      (offset ? Math.round((offset.y * (256 - distance)) / 256) : 0),
    z: e.parts.service?.flight?.height ?? 0,
  }
}

// The impact check at 468F76 subtracts the foundation allowance
// before testing the 42-lepton fuse. Misses keep the drop coordinates.
export function verticalImpact(
  blast: BlastPoint,
  at: Point,
  d: Pick<Product, 'width' | 'height'>,
): BlastPoint {
  const x = at.x * 256 + (d.width - 1) * 128,
    y = at.y * 256 + (d.height - 1) * 128
  return leptonDistance(x - blast.x, y - blast.y, blast.z) < 64 * (d.width + d.height) + 42
    ? { x, y, z: 0 }
    : blast
}

export function verticalBomb(
  origin: BlastPoint,
  aim: Point,
  facing: number,
  muzzle: Product['muzzle'],
  acceleration: number,
) {
  const angle = ((facing - 2) * Math.PI) / 4
  const { forward = 0, lateral = 0, height = 0 } = muzzle ?? {}
  const x = origin.x + Math.trunc(forward * cosine(angle) - lateral * sine(angle))
  const y = origin.y + Math.trunc(forward * sine(angle) + lateral * cosine(angle))
  const z = Math.max(0, origin.z + height)
  // Over the target the projectile enters the target volume before it
  // reaches ground level. Otherwise it keeps its launch X/Y throughout.
  const onTarget = z > 0 && Math.abs(x - aim.x * 256) < 128 && Math.abs(y - aim.y * 256) < 128
  const fall = Math.max(0, z - (onTarget ? 160 : 0))
  const ticks = Math.ceil((Math.sqrt(1 + (8 * fall) / acceleration) - 1) / 2)
  return { ticks, blast: onTarget ? { x: aim.x * 256, y: aim.y * 256, z: 0 } : { x, y, z: 0 } }
}

/** Inviso anti-air flak scatters over a random radius, rather than
 * sampling uniformly over the area. Distance to the aim point is 3D. */
export function flakBurst(
  origin: Point,
  aim: Point,
  mount: Mount,
  altitude: number,
  range: number,
  scatter: number,
  direction: number,
): BlastPoint {
  const muzzle = mount.muzzle
  const dx = (aim.x - origin.x) * 256,
    dy = (aim.y - origin.y) * 256
  // 0x46874e measures from the barrel, including the building turret
  // pivot. For NAFLAK aimed east that puts it 19 east and 111 north
  // of the cell centre. A mobile mount rotates around the unit itself.
  const pivot = mount.turretAnimX !== undefined ? turretMuzzle(dx, dy, mount) : undefined
  const x = pivot ? dx - pivot.x : Math.sqrt(dx * dx + dy * dy) - (muzzle?.forward ?? 0)
  const y = pivot ? dy - pivot.y : (muzzle?.lateral ?? 0)
  const distance = Math.trunc(root(x * x + y * y + (altitude - (muzzle?.height ?? 0)) ** 2))
  const radius = Math.trunc((scatter * distance) / Math.max(1, range / 100))
  const theta = (direction * Math.PI) / 4096
  return {
    x: Math.trunc(aim.x * 256 + radius * cosine(theta)),
    y: Math.trunc(aim.y * 256 + radius * sine(theta)),
    z: altitude,
  }
}

/** A fixed gun may fire within 1/32 turn, and a guided round within
 * 1/16. A turret with a straight projectile checks again on the frame
 * after it stops. Interpolate the whole turn, including its remainder,
 * so changing targets midway does not snap the mount to the old goal. */
export function aimVehicle(
  s: Service,
  dx: number,
  dy: number,
  rate: number,
  turret: boolean,
  guided: boolean,
  now: number,
) {
  const bearing = Math.trunc((angle(dy, dx) + Math.PI / 2) * turnScale) & 65535
  return aimTowards(s, bearing, rate, turret, guided, now)
}

export function aimTowards(
  s: Service,
  bearing: number,
  rate: number,
  turret: boolean,
  guided: boolean,
  now: number,
) {
  let mount = s.turret
  const initial = (s.hull ?? s.facing * 32) * 256
  const current = mount ? (mount.bearing - mount.step * Math.max(0, mount.until - now)) & 65535 : initial
  const delta = ((bearing - current + 98304) & 65535) - 32768
  if (!mount || mount.bearing !== bearing) {
    const duration = Math.floor(Math.abs(delta) / (rate * 256))
    const step = duration ? Math.trunc(delta / duration) : 0
    mount = s.turret = { bearing, step, until: now + duration }
  }
  const heading = (bearing - mount.step * Math.max(0, mount.until - now)) & 65535
  s.facing = ((heading + 4096) >>> 13) & 7
  if (!turret) s.hull = ((heading + 128) >>> 8) & 255
  // A short pivot on a fast chassis can complete in zero timer ticks.
  // The firing check still sees the original alignment on that update.
  const error = mount.step ? Math.abs(mount.step * Math.max(0, mount.until - now)) : Math.abs(delta)
  return guided ? error <= 4096 : turret ? !mount.step || now > mount.until : error <= 2048
}

/** Rotate FLH in 32 facings and mirror the other barrel on a salvo. */
export function guidedLaunch(
  p: Point,
  heading: number,
  muzzle: Product['muzzle'],
  second: boolean,
  bank = 0,
) {
  const a = (Math.round((heading - 64) / 8) * Math.PI) / 16
  const { forward = 0, lateral = 0 } = muzzle ?? {}
  const { side, height } = bankOffset(second ? lateral : -lateral, muzzle?.height ?? 0, bank)
  return {
    x: p.x * 256 + Math.trunc(forward * cosine(a) - side * sine(a)),
    y: p.y * 256 + Math.trunc(forward * sine(a) + side * cosine(a)),
    z: Math.trunc(height),
  }
}

type Guidance = NonNullable<Armament['guidance']>
type Phase = {
  start: number
  id: number
  variation: number
  aircraft?: boolean
  air?: boolean
  radial?: number
  samples?: BlastPoint[]
}

export function levelLaunch(origin: BlastPoint, heading: number) {
  return { ...origin, speed: 1, yaw: ((heading - 64) * Math.PI) / 128 }
}

function bearing(x: number, y: number) {
  return Math.trunc((Math.PI / 2 - angle(-y, x)) * turnScale) & 65535
}

function rescale(component: number, length: number, desired: number) {
  return length ? (component * desired) / length : 0
}

// Accelerate along the current bearing. Store the scalar speed directly
// so rounding the movement vector never feeds back into acceleration.
export function advanceLevel(
  state: ReturnType<typeof levelLaunch>,
  target: BlastPoint,
  cap: number,
  cfg: Guidance,
  phase: number,
  variation: number,
  locked = false,
) {
  // 0x466C27 measures from the old coordinate. The new position is
  // only committed after choosing the turn limit for this update.
  const near = leptonDistance(target.x - state.x, target.y - state.y, target.z - state.z) < 256
  const ax = cosine(-state.yaw),
    ay = -sine(-state.yaw)
  state.speed = Math.min(cap, state.speed + cfg.acceleration)
  state.x += Math.trunc(state.speed * ax)
  state.y += Math.trunc(state.speed * ay)
  state.z = 1
  if (locked) return
  const dx = target.x - state.x,
    dy = target.y - state.y
  const from = bearing(ax, ay),
    to = bearing(dx, dy)
  const delta = ((to - from + 98304) & 65535) - 32768
  // MissileROTVar is phased on the projectile ID and absolute frame.
  const rate = Math.trunc(
    cfg.turnRate * (1 + (variation / 100) * (1 + sine((2 * Math.PI * (phase % 15)) / 15))),
  )
  const turn = Math.trunc(rate * (near ? 1.5 : 1)) * 256
  const next = ((from + Math.sign(delta) * Math.min(turn, Math.abs(delta))) << 16) >> 16
  state.yaw = (next - 16383) / turnScale
  return next
}

// The steering point follows the hull. The proximity fuse keeps the
// coordinates recorded at release, even after the ship moves away.
function levelFuse(
  state: ReturnType<typeof levelLaunch>,
  fuse: BlastPoint,
  goal: BlastPoint,
  previous: number,
) {
  const half = Math.floor(leptonDistance(fuse.x - state.x, fuse.y - state.y, fuse.z - state.z) / 2)
  // Proximity radius is half of one step.
  const gap = leptonDistance(goal.x - state.x, goal.y - state.y, Math.trunc((goal.z - state.z) / 4))
  if (half < 32 || gap <= state.speed / 2) return -1
  if (half < 256 && half > previous) return -2
  return half
}

// Only integer state is stored in snapshots. Speed is already a native
// single-precision length and the post-turn yaw is a 16-bit direction.
export function trackTorpedo(
  origin: BlastPoint,
  fuse: BlastPoint,
  heading: number,
  serial: number,
): Pursuit {
  return {
    ...origin,
    z: 1,
    fuse,
    yaw: (heading * 256) & 65535,
    age: 0,
    closest: 0x7fffffff,
    level: { speed: 1, phase: serial % 15, progress: 0 },
  }
}
export function pursueTorpedo(
  p: Pursuit,
  target: BlastPoint | undefined,
  speed: number,
  cfg: Guidance,
  tick: number,
  variation: number,
) {
  const goal = target ?? p.fuse
  const level = p.level!
  const state = {
    x: p.x,
    y: p.y,
    z: p.z,
    speed: level.speed,
    yaw: p.age ? (((p.yaw << 16) >> 16) - 16383) / turnScale : ((p.yaw / 256 - 64) * Math.PI) / 128,
  }
  const yaw = advanceLevel(
    state,
    goal,
    Math.max(1, Math.floor(speed / 100)),
    cfg,
    tick + level.phase,
    variation,
  )
  // 0x466EB6 compares both positions against the *same* current
  // contact. After 60 active updates the accumulator decays by 1/60.
  // A projectile that has turned away may recover on its next pass.
  const before = leptonDistance(p.x - goal.x, p.y - goal.y, p.z - goal.z)
  const after = leptonDistance(state.x - goal.x, state.y - goal.y, state.z - goal.z)
  const unit = 1000000
  if (p.age >= 60) level.progress = Math.trunc((level.progress * 59) / 60)
  level.progress += (before - after) * unit
  p.velocity = { x: state.x - p.x, y: state.y - p.y, z: state.z - p.z }
  p.x = state.x
  p.y = state.y
  p.z = state.z
  p.yaw = (yaw ?? p.yaw) & 65535
  level.speed = state.speed
  if (p.age++ < cfg.arm) return 'flying'
  const distance = levelFuse(state, p.fuse, goal, p.closest)
  if (distance === -1) return 'hit'
  if (distance === -2 || (p.age > 60 && level.progress >= 0 && level.progress < 60 * unit)) return 'miss'
  p.closest = distance
  return 'flying'
}

// A guided round starts at speed 1. The original advances position
// with integer components, then changes heading. The fuse compares
// half the remaining 3D distance with 32 or its last minimum.
export function guidedFlight(
  origin: BlastPoint,
  aim: Point,
  heading: number,
  altitude: number,
  speed: number,
  cfg: Guidance,
  heightAt?: (elapsed: number) => number,
  phase?: Phase,
) {
  const tx = aim.x * 256,
    ty = aim.y * 256
  if (phase?.air && !cfg.level) {
    const seeker = trackAircraft(
      origin,
      { x: tx, y: ty, z: altitude },
      heading,
      !!cfg.courseLock,
      phase.aircraft,
      phase.id,
      phase.radial,
    )
    for (let ticks = 0; ticks < 512; ticks++) {
      const state = pursue(seeker, seeker.fuse, speed, cfg, phase.start + ticks, phase.variation)
      const { x, y, z } = seeker
      phase.samples?.push({ x, y, z })
      if (state === 'hit') return { ticks }
      if (state === 'miss') return { ticks, blast: { x, y, z } }
    }
    return { ticks: 512 }
  }
  let { x, y, z } = origin
  const cap = Math.max(1, Math.floor(speed / 100))
  const locked = cfg.courseLock ?? 0
  const level = cfg.level ? levelLaunch(origin, heading) : undefined
  const fuse = { x: tx, y: ty, z: altitude }
  const surface = { ...fuse }
  let yaw = locked ? (heading * Math.PI) / 128 : angle(ty - y, tx - x)
  // Air-to-ground missiles leave the pylons on a shallow descent.
  // They accelerate from the rack, then dive directly at the target.
  // BulletClass passes WhatAmI()==Aircraft to 0x5b25fe. A Patriot
  // heading for an aircraft or cruise missile skips the loft profile
  // used against JumpJet infantry and vehicles.
  const direct = phase?.aircraft
  const descending = !direct && !cfg.level && !locked && z - altitude >= 512
  const rising =
    !direct && !descending && !cfg.level && !locked && Math.hypot(tx - x, ty - y, altitude - z) >= 1024
  const levelPitch = Math.PI / 4
  const turn = (cfg.turnRate * Math.PI) / 128
  let previous = Infinity
  const limit = Math.min(2048, Math.ceil(Math.hypot(tx - x, ty - y) / cap) + cap + cfg.arm + 64)
  for (let ticks = 0; ticks < limit; ticks++) {
    const velocity = Math.min(cap, 1 + (ticks + 1) * cfg.acceleration)
    if (level) {
      const current = (phase?.start ?? 0) + ticks
      surface.z = heightAt?.(ticks) ?? altitude
      advanceLevel(
        level,
        surface,
        cap,
        cfg,
        current + (phase?.id ?? 0),
        phase?.variation ?? 25,
        ticks + 1 < locked,
      )
      ;({ x, y, z } = level)
    } else {
      const horizontal = Math.hypot(tx - x, ty - y)
      const climb = rising && ticks < 10
      // A high missile switches from its shallow dive to direct
      // pursuit inside the last three cells.
      const dive = descending && horizontal >= 768
      const pitch = direct
        ? angle(altitude - z, horizontal)
        : descending
          ? dive
            ? -Math.PI / 16
            : angle(altitude - z, horizontal)
          : climb
            ? levelPitch
            : Math.max(-levelPitch, Math.min(levelPitch, angle(altitude - z, horizontal)))
      const stride = velocity * cosine(pitch)
      x += Math.trunc(stride * cosine(yaw))
      y += Math.trunc(stride * sine(yaw))
      z += Math.trunc(velocity * sine(pitch)) + (climb ? 18 : dive ? -18 : 0)
    }
    phase?.samples?.push({ x, y, z })
    const dx = tx - x,
      dy = ty - y
    if (level) {
      if (ticks >= cfg.arm) {
        previous = levelFuse(level, fuse, surface, previous)
        if (previous === -1) return { ticks }
        if (previous === -2) return { ticks, blast: { x, y, z } }
      }
      continue
    }
    const half = Math.floor(Math.sqrt(dx * dx + dy * dy + (altitude - z) ** 2) / 2)
    if (ticks >= cfg.arm) {
      if (half < 32) return { ticks }
      if (half < 256 && half > previous) return { ticks, blast: { x, y, z } }
      previous = half
    }
    if (ticks + 1 < locked) continue
    const desired = angle(dy, dx)
    const delta = ((((desired - yaw) % (2 * Math.PI)) + Math.PI * 3) % (2 * Math.PI)) - Math.PI
    yaw = Math.abs(delta) <= turn ? desired : yaw + Math.sign(delta) * turn
  }
  return { ticks: limit }
}

export interface BlastPoint extends Point {
  z: number
}

// A moving aircraft can cross the fuse point before the missile arrives.
// Its seeker follows the aircraft. FuseClass keeps the original position
// and stops the shot as it starts receding (see the deck test).
export interface Pursuit extends BlastPoint {
  level?: { speed: number; phase: number; progress: number }
  fuse: BlastPoint
  velocity?: BlastPoint
  yaw: number
  age: number
  closest: number
  air?: { direct: boolean; phase: number; horizontal: number; vertical: number }
}

// Half-circle of launch tubes in the hull's reference frame (0x6feac5).
// The first and last tube differ by one segment less than 180 degrees.
export function radialDirection(heading: number, segments: number, index: number) {
  const body = ((heading * 256) << 16) >> 16
  return Math.trunc(body - 16383 + (Math.PI - (index * Math.PI) / segments) * turnScale) & 65535
}

const angular = (from: number, to: number, limit: number) => {
  const delta = ((to - from + 98304) & 65535) - 32768
  return (from + Math.sign(delta) * Math.min(limit, Math.abs(delta))) & 65535
}
const radians = (a: number) => (16383 - ((a << 16) >> 16)) / turnScale
const inclination = (h: number, z: number) => Math.trunc((Math.PI / 2 - angle(z, h)) * turnScale) & 65535
// Save the post-turn vector separately from the last visible displacement.
// During CourseLock it may pitch but may not swing towards the contact.
const precision = 10000

export function trackAircraft(
  origin: BlastPoint,
  fuse: BlastPoint,
  heading: number,
  locked: boolean,
  aircraft = false,
  serial = 0,
  radial?: number,
): Pursuit {
  const dx = fuse.x - origin.x,
    dy = fuse.y - origin.y,
    dz = fuse.z - origin.z
  const yaw = radial ?? (locked ? (heading * 256) & 65535 : bearing(dx, dy))
  const pitch = radians(inclination(root(dx * dx + dy * dy), dz))
  return {
    ...origin,
    fuse,
    yaw,
    age: 0,
    closest: 0x7fffffff,
    air: {
      direct: aircraft,
      phase: serial % 15,
      horizontal: Math.round(precision * cosine(pitch)),
      vertical: Math.round(precision * sine(pitch)),
    },
  }
}

export function pursue(
  p: Pursuit,
  target: BlastPoint | undefined,
  speed: number,
  cfg: Guidance,
  tick = 0,
  variation = 25,
) {
  const goal = target ?? p.fuse
  const air = p.air!
  const cap = Math.max(1, Math.floor(speed / 100))
  const near = leptonDistance(goal.x - p.x, goal.y - p.y, goal.z - p.z) < 256
  const heading = radians(p.yaw),
    horizontal = air.horizontal / precision
  const x = horizontal * cosine(heading),
    y = -horizontal * sine(heading),
    z = air.vertical / precision
  const length = root(x * x + y * y + z * z)
  if (!length) return 'miss'
  const velocity = length < cap ? Math.min(cap, length + cfg.acceleration) : length
  const vx = rescale(x, length, velocity),
    vy = rescale(y, length, velocity),
    vz = rescale(z, length, velocity)
  p.velocity = { x: Math.trunc(vx), y: Math.trunc(vy), z: Math.trunc(vz) }
  p.x += p.velocity.x
  p.y += p.velocity.y
  p.z += p.velocity.z
  // Move first. 0x466d31 passes a zero turn limit until course unlock.
  // 0x5b2414 measures the horizontal gap, but the loft height derives
  // from the full three-dimensional distance (0x5b23d8).
  const dx = goal.x - p.x,
    dy = goal.y - p.y,
    dz = goal.z - p.z
  const ground = root(dx * dx + dy * dy)
  const distance = leptonDistance(dx, dy, dz)
  const locked = ++p.age < (cfg.courseLock ?? 0)
  const rate = Math.trunc(
    cfg.turnRate * (1 + (variation / 100) * (1 + sine((2 * Math.PI * ((tick + air.phase) % 15)) / 15))),
  )
  const turn = locked ? 0 : Math.trunc(rate * (near ? 1.5 : 1)) * 256
  p.yaw = angular(bearing(x, y), bearing(dx, dy), turn)
  const stride = root(vx * vx + vy * vy)
  const pitch = inclination(stride, vz)
  let desired = inclination(ground, dz),
    limit = Math.trunc((turn + 256) / 2)
  // Against aircraft the seeker follows the target directly. Against a
  // vehicle or infantry aloft it cruises over obstacles until three cells
  // away, then turns into the target. The height correction is independent
  // of the next velocity vector (0x5b2604 to 0x5b28db).
  if (!air.direct && turn > 256 && ground >= 769) {
    const error = p.z - Math.min(5, Math.floor(distance / 256)) * 104
    if (Math.abs(error) > 20) {
      const correction = -18 * Math.sign(error)
      p.velocity.z += correction
      p.z += correction
    }
    desired = error < -52 ? 8192 : error > 52 ? 18432 : 16384
    limit = Math.trunc(turn / 2)
  }
  const next = radians(angular(pitch, desired, limit))
  const magnitude = root(stride * stride + vz * vz),
    flat = cosine(radians(pitch))
  const base = flat ? Math.min(stride / flat, magnitude * 2) : magnitude
  air.horizontal = Math.round(base * cosine(next) * precision)
  air.vertical = Math.round(magnitude * sine(next) * precision)
  // Target proximity and the fixed fuse point have separate jobs.
  if (p.age > cfg.arm) {
    if (target && leptonDistance(goal.x - p.x, goal.y - p.y, goal.z - p.z) < 128) return 'hit'
    const half = Math.floor(leptonDistance(p.fuse.x - p.x, p.fuse.y - p.y, p.fuse.z - p.z) / 2)
    if (half < 32 || (half < 256 && half > p.closest)) return 'miss'
    p.closest = half
  }
  return p.age >= 512 ? 'miss' : 'flying'
}

// DepthCharge and NormalBomb are constant-speed diving projectiles.
// Release precedes the plane's movement. Damage occurs on reaching the
// proximity fuse, including the vertical component of the flight.
export function strafeFlight(from: BlastPoint, aim: Point, speed: number, height: number) {
  const distance = Math.sqrt(
    (from.x - aim.x * 256) ** 2 + (from.y - aim.y * 256) ** 2 + (from.z - height) ** 2,
  )
  return Math.max(0, Math.ceil(((distance - 64) * 100) / speed) - 1)
}

// Impact at the nose, in leptons. The height can be negative when the
// final move carries the nose below the surface before the next check.
export function missileBlast(rules: ReadRules, e: ReadActor, tick?: number): BlastPoint | undefined {
  const { from, shot, launch } = e.parts.missile!
  const path = course(rules, e)
  const preparation = rules.strategy!.weapons[shot.weapon]!.windup ?? 0
  // At zero HP RocketLocomotion still detonates the live nose
  // (0x662fd5). Do not deliver the payload to the original target.
  const last =
    tick === undefined ? path?.at(-1) : path?.[Math.min(path.length - 1, tick - launch - preparation)]
  const cfg = rules.strategy!.weapons[shot.weapon]!.flight?.course
  if (!cfg || !rules.weapons[shot.weapon]!.radius) return
  if (!path && tick !== undefined) {
    const point = missilePosition(rules, e, tick)
    return { x: Math.round(point.x * 256), y: Math.round(point.y * 256), z: point.lift ?? 0 }
  }
  if (!last) return
  const tip = nosePosition(last, cfg.body)
  return { x: from.x * 256 + tip.x, y: from.y * 256 + tip.y, z: tip.z }
}

export interface MissilePose {
  progress: number
  lift?: number
  /** Height above the projected cell. Gameplay uses lift in the launch frame. */
  visualLift?: number
  pitch?: number
  heading?: number
  ignition?: 1 | 2
  trail?: true
}

export function missilePosition(
  rules: ReadRules,
  e: ReadActor,
  tick: number,
  terrain?: { ground: number; rise: number },
): Point & MissilePose {
  const { from, shot, launch } = e.parts.missile!
  const time = Math.max(0, Math.min(tick, shot.due) - launch),
    duration = shot.due - launch
  const meta = rules.strategy!.weapons[shot.weapon]!
  const flight = meta.flight
  const relief = terrain && (terrain.ground || terrain.rise) ? terrain : undefined
  if (flight?.course) {
    const rail = flight.course
    const preparation = rail.initialPitch !== undefined ? (meta.windup ?? 0) : 0
    const track = course(rules, e)
    if (track?.length) {
      const point = rocketStep(track, rail, preparation, time)
      // Native rail launches climb to the same absolute cruise height over
      // sea and cliffs. Only the dive changes for a raised target. Keep the
      // original horizontal track and fuse clock for replays and AA fire.
      const dive =
        relief && relief.rise > 0 && point.pitch < 0 ? course(rules, e, relief.rise) : undefined
      const pose = dive?.length ? rocketStep(dive, rail, preparation, time) : point
      // If there is no higher intercept (including a downward shot),
      // blend the altitude difference in only on the descent.
      const descent =
        !dive && point.pitch < 0 ? Math.max(0, 1 - (point.z * 100) / Math.max(1, flight.altitude)) : 0
      // The motor starts after the pause and tilt stages. Submerged
      // launchers also vent on release and while lifting through water.
      const submerged = rail.height < 0
      const ignite = time === preparation || (submerged && time < preparation && time % 24 === 0)
      return {
        ...(ignite ? { ignition: submerged && time === 0 ? 2 : 1 } : {}),
        ...(time >= preparation && (time - preparation) % 3 === 0 ? { trail: true } : {}),
        x: from.x + point.x / 256,
        y: from.y + point.y / 256,
        progress: Math.max(0, time - preparation) / Math.max(1, duration - preparation),
        lift: point.z,
        ...(relief ? { visualLift: pose.z - relief.ground + relief.rise * descent } : {}),
        pitch: pose.pitch,
        heading: point.heading / 32,
      }
    }
  }
  const delay = flight?.course ? Math.min(duration - 1, meta.windup ?? 0) : 0
  const elapsed = Math.max(0, time - delay)
  const t = elapsed / (duration - delay)
  const progress = flight
    ? flightFraction(elapsed, duration - delay, rules.weapons[shot.weapon]!.speed, flight)
    : t * t * (3 - 2 * t)
  const arc = flight?.course ? (4 * progress * (1 - progress) * flight.altitude) / 100 : 0
  return {
    ...(flight?.course
      ? {
          lift: Math.round(arc),
          ...(relief ? { visualLift: Math.round(arc + progress * relief.rise) - relief.ground } : {}),
          pitch: 1 - 2 * progress,
          ...(time === delay ? { ignition: 1 as const } : {}),
          ...(time >= delay && elapsed % 3 === 0 ? { trail: true as const } : {}),
        }
      : {}),
    x: from.x + (shot.x - from.x) * progress,
    y: from.y + (shot.y - from.y) * progress,
    progress,
  }
}
