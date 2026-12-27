import type { Product, Service, Strategy } from './strategy.js'
import type { flightSurface } from './occupation.js'
import { cosine, sine, direction, turn, turnScale } from './angles.js'
import { infantryOffset } from './walking.js'
import { CELL, DIAGONAL, type GameWorld, type Actor } from './model.js'

type Aircraft = Pick<Product, 'jumpjet' | 'fixedWing'>
type Timing = NonNullable<Strategy['timing']>
const approach = (x: number, y: number, amount: number) =>
  x < y ? Math.min(x + amount, y) : Math.max(x - amount, y)

// The first locomotor update moves by Crash. Later updates first
// lower the normal flight target by Climb and then apply Crash again.
export function wreckHeight(jet: NonNullable<Product['jumpjet']>, height: number, age: number) {
  return Math.max(0, height - (jet.crash ?? 0) - age * (jet.climb + (jet.crash ?? 0)))
}

export function wreckDuration(jet: NonNullable<Product['jumpjet']>, height: number) {
  return Math.ceil(wreckHeight(jet, height, 0) / (jet.climb + (jet.crash ?? 0)))
}

// FlyLocomotion 0x4CD6BB first applies 1,2,... to the height.
// If airborne after that check it also travels horizontally and drops
// by 20, stopping at height 1. The last update lands without travelling.
export function planeHeight(height: number, age: number) {
  const n = age + 1
  const z = height - (n * (41 + n)) / 2
  return z <= -20 ? 0 : Math.max(1, z)
}

// FlyLocomotion's draw matrix banks for the whole facing timer
// (0x4CF780). Positive heading change lowers the right-hand wing.
export function planeBank(course: { remaining: number; step: number }, rollAngle = 0) {
  return course.remaining ? Math.sign(course.step) * rollAngle : 0
}

export function bankOffset(side: number, height: number, degrees: number) {
  if (!degrees) return { side, height }
  const angle = (degrees * Math.PI) / 180,
    c = cosine(angle),
    s = sine(angle)
  return { side: side * c + height * s, height: height * c - side * s }
}

export function planeMotion(speed: number, bearing: number) {
  const theta = (16383 - ((bearing << 16) >> 16)) / turnScale
  return { x: Math.floor(speed * cosine(theta)), y: Math.floor(-speed * sine(theta)) }
}

// A dead pilot stops issuing new steering commands. The facing timer
// still completes the turn that was in progress when the plane was hit.
export interface Drift {
  speed: number
  bearing: number
  step: number
  remaining: number
}

export function planeDrift({ speed, bearing, step, remaining }: Drift, ticks: number) {
  let x = 0,
    y = 0
  const turning = Math.min(Math.floor(ticks), remaining)
  for (let i = 0; i < turning; i++) {
    const m = planeMotion(speed, bearing + step * i)
    x += m.x
    y += m.y
  }
  const heading = (bearing + turning * step) & 65535
  const m = planeMotion(speed, heading)
  return { x: x + m.x * (ticks - turning), y: y + m.y * (ticks - turning), heading }
}

export function planeFall(
  height: number,
  point: { x: number; y: number },
  speed: number,
  bearing: number,
  step = 0,
  remaining = 0,
) {
  let duration = 0
  while (planeHeight(height, duration) > 0) duration++
  const motion = planeDrift({ speed, bearing, step, remaining }, duration)
  return { duration, x: point.x + motion.x, y: point.y + motion.y }
}

// An airborne map unit may have no previous locomotor update. Use the
// same cruise height as targeting and rendering on its first command.
export function flightState(s: Service, jet: Product['jumpjet']) {
  const airborne = jet && !s.parked
  return (s.flight ??= { height: airborne ? jet.height : 0, speed: 0, launch: airborne ? 1 : 0 })
}

// Keep the vertical state independent of the tile reservation. A new
// destination in mid-air must not trigger another take-off.
export function flightStride(
  s: Service,
  d: Aircraft,
  timing: Timing,
  stride: number,
  remaining: number,
  land: boolean,
  bombing: boolean,
  clearance = 0,
  hoverUntilDeployment = false,
) {
  const jet = d.jumpjet
  const height = jet?.height ?? (d.fixedWing ? timing.flightLevel : undefined)
  if (!height || s.sortie || s.wing) return stride
  const flight = flightState(s, jet)
  const top = Math.max(1, Math.floor(stride / 100))
  if (jet) {
    if (!flight.launch) {
      flight.launch = 1
      return 0
    }
    // The climb is applied after deciding whether the engine can move.
    const airborne = flight.height >= clearance + Math.floor(height / 2)
    // A bomber over a ground target climbs one original elevation step.
    let level = height,
      goal = top
    if (airborne && land && !jet.balloon) {
      if (remaining < 25) return Math.max(1, remaining * 100)
      if (remaining < 2 * top) {
        level = Math.trunc(height / 2)
        goal = Math.max(1, Math.floor(top / (remaining < top ? 8 : 4)))
      } else if (remaining < Math.trunc((50 * top) / jet.turnRate)) {
        level = Math.trunc((3 * height) / 4)
        goal = Math.trunc(top / 2)
      }
    }
    // DeployToLand keeps the ordinary horizontal approach and braking.
    // Until deployment only the altitude regulator stays at cruise.
    if (hoverUntilDeployment && land) level = height
    const target = level + Math.max(bombing ? 85 : -Math.floor(level / 2), clearance)
    flight.height = approach(flight.height, target, jet.climb)
    if (!airborne) return 0
    // Acceleration and braking differ. Passing the desired speed can
    // reverse the regulator in the same tick (native 0x54d138).
    if (flight.speed < goal * 100)
      flight.speed = Math.min(top * 100, flight.speed + jet.acceleration * 100)
    if (flight.speed > goal * 100) flight.speed = Math.max(0, flight.speed - jet.acceleration * 150)
    return Math.max(100, Math.trunc(flight.speed / 100) * 100)
  }
  flight.height = Math.min(height, flight.height + 20)
  // Two vertical frames, then ten equal throttle increments.
  flight.launch = Math.min(13, flight.launch + 1)
  const phase = flight.launch - 2
  if (phase <= 0) return 0
  const speed = Math.floor((top * Math.min(phase, 10)) / 10)
  flight.speed = Math.max(1, Math.min(top, speed)) * 100
  if (land && remaining <= 50) return Math.max(1, remaining * 100)
  if (land && remaining < 500)
    flight.speed = Math.min(flight.speed, Math.max(1, Math.floor((remaining * top) / 500)) * 100)
  return flight.speed
}

// Draining and bombing use the geometric roof centre, including half cells.
// Sample one cell ahead during the approach. The rear edge contributes
// half height when the front of the course is already beyond a building.
export function steerOverBuilding(
  s: Service,
  jet: NonNullable<Product['jumpjet']>,
  stride: number,
  origin: { x: number; y: number },
  start: { x: number; y: number },
  target: number,
  tx: number,
  ty: number,
  field: ReturnType<typeof flightSurface>,
) {
  const f = flightState(s, jet)
  const c = (f.disc ??= {
    x: start.x,
    y: start.y,
    bearing: (s.flightHeading ?? 2) * 8192,
    remaining: 0,
    step: 0,
    target,
    arrived: false,
  })
  if (f.origin) delete f.origin
  if (c.target !== target) {
    c.arrived = false
    c.target = target
  }
  if (!f.launch) {
    f.launch = 1
    return origin
  }
  const dx = tx - c.x,
    dy = ty - c.y
  const distance = Math.trunc(Math.sqrt(dx * dx + dy * dy))
  const front = distance
    ? { x: origin.x + Math.round(dx / distance), y: origin.y + Math.round(dy / distance) }
    : origin
  const clearance = Math.max(
    -Math.floor(jet.height / 2),
    field.clearance(origin, front, f.departing ? s.factory : undefined),
  )
  const airborne = f.height >= clearance + Math.floor(jet.height / 2)
  const theta = (16383 - ((direction(c) << 16) >> 16)) / turnScale
  f.height = approach(f.height, jet.height + clearance, jet.climb)
  if (!airborne || !distance) f.speed = 0
  else {
    const top = Math.max(1, Math.trunc(stride / 100))
    const divisor =
      distance < top
        ? 8
        : distance < 2 * top
          ? 4
          : distance < Math.trunc((50 * top) / jet.turnRate)
            ? 2
            : 1
    const goal = Math.max(1, Math.trunc(top / divisor)) * 100
    if (f.speed < goal) f.speed = Math.min(top * 100, f.speed + jet.acceleration * 100)
    if (f.speed > goal) f.speed = Math.max(0, f.speed - jet.acceleration * 150)
    const speed = Math.trunc(f.speed / 100),
      { width, height } = field
    c.x = Math.max(0, Math.min((width - 1) * 256, c.x + Math.floor(speed * cosine(theta))))
    c.y = Math.max(0, Math.min((height - 1) * 256, c.y + Math.floor(-speed * sine(theta))))
    // The 0x54c163 comparison is after the planar advance.
    if ((tx - c.x) ** 2 + (ty - c.y) ** 2 < 20 ** 2) {
      c.x = tx
      c.y = ty
      f.speed = 0
    }
  }
  c.arrived = c.x === tx && c.y === ty
  // Integrate the previous turn first, then retarget for the next tick.
  if (!c.arrived && f.height >= jet.height / 2) turn(c, tx - c.x, ty - c.y, jet.turnRate)
  if (c.remaining) c.remaining--
  return { x: Math.round(c.x / 256), y: Math.round(c.y / 256) }
}

type Deployment = NonNullable<Service['deployment']>
type DeploymentArt = NonNullable<Product['deployment']>

export function deploymentFrame(motion: Deployment, art: DeploymentArt, tick: number) {
  const origin = motion.from ?? (motion.reverse ? art.frames - 1 : 0)
  const elapsed = Math.max(0, Math.floor((tick - motion.start) / art.hold))
  return motion.reverse ? Math.max(0, origin - elapsed) : Math.min(art.frames - 1, origin + elapsed)
}

// The final animation frame already represents the new firing state.
// The reverse strip reaches the folded pose on frame 1, before frame 0.
export function deploymentReady(motion: Omit<Deployment, 'ready'>, art: DeploymentArt) {
  const last = art.frames - 1
  const steps = motion.reverse ? Math.max(0, (motion.from ?? last) - 1) : last - (motion.from ?? 0)
  return motion.start + steps * art.hold + 1
}
export function changeDeployment(
  s: Service,
  d: Pick<Product, 'deployment' | 'jumpjet'>,
  now: number,
  reverse: boolean,
) {
  const art = d.deployment
  if (!art || !d.jumpjet) return
  if (s.deployment?.reverse === reverse) return
  const descent = Math.ceil((s.flight?.height ?? 0) / d.jumpjet.climb)
  if (reverse && descent) {
    delete s.deployment
    s.scanAfter = Math.min(s.scanAfter, now)
    return
  }
  // An interrupted sequence changes direction at the last displayed
  // frame. Reversing during descent only cancels the landing request.
  const prior = s.deployment
  const motion = {
    start: now + descent,
    reverse,
    ...(prior && !descent ? { from: deploymentFrame(prior, art, now - 1) } : {}),
  }
  const ready = deploymentReady(motion, art)
  s.deployment = { ...motion, ready }
  s.parked = !descent
  s.scanAfter = ready
  delete s.ascendAt
  delete s.guardAt
  if (reverse) {
    delete s.turret
    delete s.lastTurretShot
    if (s.hull !== undefined) s.facing = ((s.hull + 16) >>> 5) & 7
  }
}

export function advanceDeployment(s: Service, now: number, art: Product['deployment']) {
  const motion = s.deployment
  if (!motion) return false
  if (now < motion.ready) return true
  if (motion.reverse && s.parked) {
    s.parked = false
    s.flight = { height: 0, speed: 0, launch: 1 }
  }
  if (!art || now >= motion.ready + art.hold - 1) delete s.deployment
  return false
}

export function holdFlight(s: Service, jet: Product['jumpjet'], clearance: number) {
  const f = s.flight!
  f.speed = 0
  if (jet && !s.deployed) {
    f.height = approach(f.height, jet.height + clearance, jet.climb)
    if (f.height) s.parked = false
  }
}

export function settleFlight(s: Service, d: Aircraft, hoverUntilDeployment = false, clearance = 0) {
  const f = s.flight
  if (!f) return
  f.speed = 0
  const jet = d.jumpjet
  // A Stop on the delivery tick cancels the horizontal order only.
  // A gunship has to lift clear of the factory even before its first stride.
  const hover = (!s.parked || f.departing) && !s.deployed && (hoverUntilDeployment || s.burst)
  if (jet?.balloon || hover) {
    holdFlight(s, jet, clearance)
    return
  }
  if (!jet && !s.parked) return
  f.height = Math.max(0, f.height - (jet?.climb ?? 20))
  if (!f.height) {
    delete s.flight
    if (jet) s.parked = true
  }
}

// Thrust steers independently of the visible hull. The first few
// acceleration steps produce lateral drift even on a straight route.
const component = [0, 1, 1, 1, 0, -1, -1, -1]
// During take-off the locomotor turns from due east above one quarter
// of cruise altitude. It integrates integer X/Y components only above
// half altitude. Track the lateral offset and any initial backwards motion
// separately from the non-negative credit used for cell reservations.
export function steerJet(
  flight: NonNullable<Service['flight']>,
  jet: NonNullable<Product['jumpjet']>,
  stride: number,
  leg: number,
  remaining: number,
  credit: number,
  cost: number,
  slot: number,
) {
  const c = (flight.steering ??= { bearing: 16384, step: 0, remaining: 0, x: 0, y: 0, leg, slot })
  const dx = component[leg]!,
    dy = component[(leg + 6) % 8]!
  const count = dx * dx + dy * dy
  if (c.leg !== leg) {
    const progress = Math.round((256 * credit) / cost)
    c.leg = leg
    c.x = dx * progress
    c.y = dy * progress
  }
  if (flight.height * 4 > jet.height) {
    const offset = infantryOffset(c.slot)
    const distance = Math.max(1, Math.round(remaining / Math.sqrt(count) + (c.x * dx + c.y * dy) / count))
    turn(c, dx * distance + offset.x - c.x, dy * distance + offset.y - c.y, jet.turnRate)
  }
  const theta = (16383 - ((direction(c) << 16) >> 16)) / turnScale
  if (c.remaining) c.remaining--
  if (!stride) return 0
  // A Move order ends on the requested map cell. Resolve the final
  // half-cell with the normal arrival regulator to avoid circling.
  if (remaining <= 128) return stride
  const speed = Math.trunc(stride / 100)
  c.x += Math.floor(speed * cosine(theta))
  c.y += Math.floor(-speed * sine(theta))
  const along = Math.round(((c.x * dx + c.y * dy) * cost) / (256 * count))
  if (along >= cost) {
    c.x -= dx * 256
    c.y -= dy * 256
  }
  if (!c.remaining && along <= credit && speed === 1) return stride
  return Math.max(0, along - credit)
}

export function hoverStride(
  s: Service,
  cfg: NonNullable<Timing['hover']>,
  stride: number,
  remaining: number,
  leg: number,
  rate: number,
  credit: number,
) {
  const { acceleration, brake } = cfg
  const scale = acceleration * brake
  const prior = s.hoverThrottle
  const c = (s.hover!.steering ??= { bearing: 0, step: 0, remaining: 0, leg, drift: 0 })
  if (c.leg !== leg || prior === undefined) {
    c.drift = 0
    c.leg = leg
  }
  const dx = component[leg]!,
    dy = component[(leg + 6) % 8]!
  const diagonal = dx * dy !== 0,
    norm = diagonal ? Math.SQRT1_2 : 1
  const length = diagonal ? DIAGONAL : CELL
  const left = Math.max(1, length - credit)
  if (prior === undefined) {
    s.hoverThrottle = 0
    return 0
  }
  turn(c, left * dx + c.drift * dy, left * dy - c.drift * dx, rate * 2)
  // The propulsion vector turns separately from the body. The native
  // driver (0x515FBF) only opens the throttle within a 45-degree cone.
  const aligned = Math.abs(c.step * c.remaining) <= 0x2000
  const heading = direction(c)
  if (c.remaining) c.remaining--
  const limit = !aligned ? 0 : remaining < 240 ? Math.ceil(scale / 2) : scale
  const value = (s.hoverThrottle = approach(prior, limit, prior < limit ? brake : acceleration))
  if (!value) return 0
  const speed = Math.max(Number(value === limit), Math.floor((Math.floor(stride / 100) * value) / scale))
  const theta = (16383 - ((heading << 16) >> 16)) / turnScale
  const vx = Math.floor(speed * cosine(theta)),
    vy = Math.floor(-speed * sine(theta))
  const along = Math.round((vx * dx + vy * dy) * norm * 100)
  c.drift = Math.max(-12800, Math.min(12800, c.drift + Math.round((vy * dx - vx * dy) * norm * 100)))
  // A one-lepton diagonal stride can truncate both components to zero.
  return !vx && !vy && speed ? 100 : Math.max(0, along)
}

// Vertical speed is stored in millionths of a lepton. Phase follows the
// object's stable simulation ID, so the bob survives save and replay.
function stepHover(w: GameWorld, e: Actor, state: NonNullable<Service['hover']>, tick: number) {
  const timing = w.rules.strategy!.timing
  if (!timing?.hover) return
  const s = e.parts.service!
  const powered =
    s.disabledUntil <= tick ||
    !!(s.infected && w.rules.strategy!.products[s.infected.type]?.group === 'naval')
  hoverStep(state, timing.hover, timing.gravity, e.id, tick, powered)
}
export function hoverStep(
  state: NonNullable<Service['hover']>,
  cfg: NonNullable<Timing['hover']>,
  gravity: number,
  id: number,
  tick: number,
  powered: boolean,
) {
  const period = (cfg.bob / 1000) * 900 * (id % 2 ? 1 : 1.1)
  const phase = (tick + 2 * id) % Math.floor(period)
  const bob = 2 * sine((2 * Math.PI * phase) / period)
  const velocity = state.velocity / 1e6
  const z = Math.trunc(Math.trunc(state.height + velocity) + bob)
  const force =
    state.height < cfg.height && powered ? (gravity * (2 * cfg.height - state.height)) / cfg.height : 0
  const lift = state.height < Math.trunc(cfg.height / 4) ? Math.trunc(gravity / 3) : 0
  state.velocity = Math.round(((z < 0 ? 0 : velocity) + force + lift - gravity) * cfg.damping * 10000)
  state.height = Math.max(0, z)
}
export function hover(w: GameWorld, e: Actor) {
  if (!w.rules.strategy!.timing?.hover) return
  const motion: NonNullable<Service['hover']> = (e.parts.service!.hover ??= { height: 0, velocity: 0 })
  motion.prior = motion.height
  stepHover(w, e, motion, w.tick)
}

// A level shot keeps the release height for its fuse. Its homing
// check needs the bob at arrival.
// Project the same oscillator on a copy without advancing the victim.
export function hoverAt(w: GameWorld, e: Actor) {
  const motion = e.parts.service?.hover
  if (!motion) return
  const state = { ...motion }
  let tick = w.tick
  return (age: number) => {
    const due = w.tick + age
    while (tick < due) stepHover(w, e, state, ++tick)
    return state.height
  }
}
