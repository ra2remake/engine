import { level, service, structureAt, surface, tagged } from './base.js'
import { wallAt } from './walls.js'
import { allied, CELL, inside, position } from './model.js'
import type { Actor, GameWorld, Point, ReadRules } from './model.js'
import type { Armament } from './strategy.js'
import type { PathTerrain } from './path.js'
import { angle, turnScale } from './angles.js'
import { guidedLaunch, shellFlight, turretMuzzle, type Mount, type BlastPoint } from './trajectory.js'

type Projectile = Pick<Armament, 'subjectToElevation' | 'subjectToCliffs' | 'subjectToWalls' | 'breach'>
export type GroundShot = { air: boolean; meta: Projectile & Pick<Armament, 'minimum'>; range: number }

// [ElevationModel] uses map levels, not the projectile's flight height.
// Four levels buy two cells in both rulesets. The cap is in cells.
export function groundRange(rules: ReadRules, from: Point, to: Point, range: number, meta: Projectile) {
  return meta.subjectToElevation && rules.map.levels && level(rules, from) - level(rules, to) >= 4
    ? range + 2 * CELL
    : range
}

// Trace cell centres. Compare the next vertical and horizontal boundary
// times as integer products, stepping both axes at an exact corner. Only
// intervening cells screen the target, so the wall itself stays attackable.
// A public briefing can trace cliffs without a live world or hidden walls.
export function lineOfFire(
  rules: Pick<PathTerrain, 'map'> & Pick<ReadRules, 'strategy'>,
  from: Point,
  to: Point,
  meta: Projectile,
  w?: GameWorld,
): 'blocked' | Point | undefined {
  const walls = meta.subjectToWalls && w
  const cliffs = meta.subjectToCliffs && rules.map.levels
  if ((!walls && !cliffs) || from.under || to.under) return
  const z = cliffs ? level(rules, from) : 0
  const tx = Math.round(to.x),
    ty = Math.round(to.y)
  const dx = tx - Math.round(from.x),
    dy = ty - Math.round(from.y)
  const sx = Math.sign(dx),
    sy = Math.sign(dy)
  const ax = Math.abs(dx),
    ay = Math.abs(dy)
  let x = Math.round(from.x),
    y = Math.round(from.y),
    a = ay,
    b = ax
  for (let remaining = ax + ay; remaining > 1; remaining--) {
    const xFirst = a <= b
    if (b <= a) {
      y += sy
      b += 2 * ax
    }
    if (xFirst) {
      x += sx
      a += 2 * ay
    }
    if (x === tx && y === ty) break
    if (cliffs && level(rules, { x, y }) >= z + 4) return 'blocked'
    const wall = walls && wallAt(walls, x + y * rules.map.width)
    // Tanks will breach concrete to shoot a target behind it. A fence
    // or sandbag still accepts a direct order on the overlay itself.
    if (wall)
      return meta.breach && rules.strategy!.products[wall]?.wallLevels !== 2 ? { x, y } : 'blocked'
  }
  return undefined
}

export function cover(w: GameWorld, from: Point, to: Point, gun: GroundShot) {
  if (!gun.air && (gun.meta.subjectToCliffs || gun.meta.subjectToWalls))
    return lineOfFire(surface(w), from, to, gun.meta, w)
  return undefined
}

// The gun still aims at the original target. In particular, shortening
// its range to the blocking cell would produce a completely different arc.
export function traceShell(
  w: GameWorld,
  e: Actor,
  mount: Mount,
  from: Point,
  aim: Point,
  options: {
    gravity: number
    walls: boolean
    cliffs: boolean
    second: boolean
    target: number | undefined
    height: number
  },
) {
  const ground = surface(w)
  const floor = level(ground, aim)
  const start = position(e)
  const elevation =
    (floor - level(ground, start)) * 104 + options.height - (service(e).hover?.height ?? 0)
  const dx = (aim.x - from.x) * 256,
    dy = (aim.y - from.y) * 256
  const center = { x: (mount.width - 1) / 2, y: (mount.height - 1) / 2 }
  const muzzle =
    mount.turretAnimX !== undefined && mount.muzzle
      ? turretMuzzle(dx, dy, mount)
      : guidedLaunch(
          center,
          ((angle(dy - center.y * 256, dx - center.x * 256) + Math.PI / 2) * turnScale) / 256,
          mount.muzzle,
          options.second,
        )
  let impact: Point | undefined
  let blast: BlastPoint | undefined
  let previousHeight = (mount.muzzle?.height ?? 0) + (service(e).hover?.height ?? 0)
  let previousLevel = level(ground, start)
  const flight = shellFlight(
    dx - muzzle.x,
    dy - muzzle.y,
    (mount.muzzle?.height ?? 0) - elevation,
    options.gravity,
    (u, v, z) => {
      const cell = { x: Math.floor(aim.x + 0.5 - u / 256), y: Math.floor(aim.y + 0.5 - v / 256) }
      const atTarget = cell.x === aim.x && cell.y === aim.y
      if (start.under || aim.under) return atTarget
      // The fuse tests the height BEFORE this step. High rounds can
      // still be above the fuse when they leave the far edge of the cell.
      if (atTarget && previousHeight < 208) return true
      const at = level(ground, cell)
      const h = z + (floor - at) * 104 + options.height
      const crest = options.cliffs && at >= previousLevel + 4 && h < 0
      previousHeight = h
      previousLevel = at
      if (h <= -416 || crest || !inside(ground.map, cell)) {
        impact = {
          x: Math.max(0, Math.min(ground.map.width - 1, cell.x)),
          y: Math.max(0, Math.min(ground.map.height - 1, cell.y)),
        }
        blast = { x: Math.round(aim.x * 256 - u), y: Math.round(aim.y * 256 - v), z: 0 }
        return true
      }
      const key = cell.x + cell.y * ground.map.width
      // Solid wall overlays intercept on entry into their cell. Other
      // structures only intercept within half a cell of their origin in 3D.
      if (!options.walls || !wallAt(w, key)) {
        const x = (aim.x - cell.x) * 256 - u,
          y = (aim.y - cell.y) * 256 - v
        if (x * x + y * y + h * h >= 128 * 128) return false
        const site = structureAt(w, key)
        if (
          !site ||
          site.id === options.target ||
          allied(w.rules, e.owner, site.owner) ||
          tagged(w.rules, site.type, 'wall')
        )
          return false
      }
      impact = cell
      return true
    },
  )
  return { ...flight, impact, blast }
}
