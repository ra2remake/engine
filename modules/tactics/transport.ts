import { disembark, level, pointKey, ring, sameLayer, service, spec, surface } from './base.js'
import { distanceSquared, position, same, stop, terrainSpeed } from './model.js'
import type { Actor, GameWorld, Point } from './model.js'
import { Occupation } from './occupation.js'
import { routeKey } from './layers.js'

// Do not turn a move over open water into a move to an arbitrary shore.
// For obstructed land, prefer a free pad on the approach side.
export function landingCell(w: GameWorld, craft: Actor, at: Point, cells: Occupation) {
  const floor = surface(w)
  if (!terrainSpeed(floor, 'track', at)) return
  const from = position(craft)
  const free = (p: Point) => {
    const key = pointKey(w, p)
    return (
      terrainSpeed(floor, 'track', p) &&
      terrainSpeed(floor, 'air', p) &&
      !cells.ground.has(key) &&
      !cells.aprons.has(key) &&
      (same(p, from) || !cells.air.has(key))
    )
  }
  if (free(at)) return at
  for (let n = 1; n <= 3; n++) {
    const near = [...ring(at, 1, 1, n)].filter(free)
    if (near.length)
      return near.sort(
        (a, b) =>
          distanceSquared(a, at) - distanceSquared(b, at) ||
          distanceSquared(a, from) - distanceSquared(b, from),
      )[0]
  }
  return undefined
}

const axis = [0, 1, 1, 1, 0, -1, -1, -1]
const turns = [0, 1, -1, 2, -2, 3, -3, 4]

// Leave through the rear, step clear if space permits. A second ring
// is never an alternative to a blocked door. The road and the ground
// under a high bridge may have different occupants at the same XY.
function passengerDoor(w: GameWorld, host: Actor) {
  const s = service(host),
    passenger = s.passengers[0]!
  const floor = surface(w),
    at = position(host)
  const unit = floor.units[passenger.type]!
  const infantry = floor.strategy!.products[passenger.type]!.group === 'infantry'
  const cells = new Occupation(w)
  const rear = (s.facing + 4) & 7
  const { width, height } = floor.map
  function free(from: Point, dx: number, dy: number) {
    const cell = sameLayer(floor, from, { x: from.x + dx, y: from.y + dy })
    if (
      !terrainSpeed(floor, unit.movement, cell) ||
      Math.abs(level(floor, cell) - level(floor, from)) > 1
    )
      return
    const key = routeKey(width, height, cell)
    if (cells.aprons.has(key)) return
    const slot = infantry ? cells.spawnSlot(cell, passenger.owner, 2) : 0
    if (!slot && (infantry || cells.ground.has(key))) return
    return { cell, slot }
  }
  for (const turn of turns) {
    const direction = (rear + turn) & 7
    const dx = axis[direction]!,
      dy = axis[(direction + 6) & 7]!
    const door = free(at, dx, dy)
    if (!door) continue
    if (dx && dy && !free(at, dx, 0) && !free(at, 0, dy)) continue
    const clear = free(door.cell, dx, dy)
    return clear ? { ...door, clear: clear.cell } : door
  }
  return undefined
}

// One physical door. Repeating the command cannot advance the next
// passenger, and a new move cancels the rest of the unload mission.
export function unloadPassenger(w: GameWorld, host: Actor, request = false) {
  const s = service(host)
  const jet = spec(w, host).jumpjet
  const inTransit = jet && host.parts.order.kind === 'move'
  if (request) {
    if (s.mission?.kind === 'unload') return null
    if (jet && (jet.balloon || (!inTransit && !terrainSpeed(surface(w), 'track', position(host)))))
      return 'SITE_BLOCKED'
  } else if (host.parts.order.kind !== 'idle') return null
  const ready = !inTransit && !s.takeoff && !s.flight && (!jet || s.parked) && w.tick >= s.workAt
  const door = ready && s.passengers.length && passengerDoor(w, host)
  if (ready && !door) {
    // A rejected order must leave the previous mission and route intact.
    if (!request) s.mission = null
    return 'EXIT_BLOCKED'
  }
  if (request) {
    if (!inTransit) stop(host)
    s.mission = { kind: 'unload', target: null }
  }
  // An airborne map spawn may have no previous movement record.
  if (jet && !s.parked && !s.flight && !s.takeoff && !inTransit)
    s.flight = { height: jet.height, speed: 0, launch: 1 }
  if (!door) return null
  disembark(w, host, true, door)
  if (!s.passengers.length) s.mission = null
  else s.workAt = w.tick + (w.rules.strategy!.timing?.unloadMissionRate ?? 14) + 1
  return null
}
