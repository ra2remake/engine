import { travelPermille } from './timing.js'
import { routePoint } from './layers.js'
import { cellKey, stepCost } from './path.js'
import {
  CELL,
  DIAGONAL,
  facing,
  position,
  terrainSpeed,
  type ReadActor,
  type ReadRules,
  type GameWorld,
} from './model.js'

// On the crossing frame the motor has released its reservation and the
// next one is not booked yet. Display the carried distance on a continuing
// straight route without advancing the simulation or reserving a cell.
export function observedTravel(
  rules: ReadRules,
  e: ReadActor,
  bridgeDamage?: Readonly<Record<number, number>>,
) {
  const { motor, service: status } = e.parts
  const halt = status?.halt
  let moving = halt?.to ?? motor.next
  // Only a continuing move can have a displayed stride without a
  // reservation. Stationary guards need no terrain or product lookup.
  if (!moving && e.parts.order.kind !== 'move') return { moving, travel: 0 }
  let credit = halt?.credit ?? motor.credit
  const d = rules.strategy?.products[e.type]
  const timing = rules.strategy?.timing
  const { width, height } = rules.map
  const p = position(e)
  const key = status?.route[0]
  if (
    !moving &&
    key !== undefined &&
    timing &&
    d?.driveSteps &&
    status?.driveCarry &&
    status.driveCarry > 0 &&
    !status.blocked
  ) {
    const next = routePoint(width, height, key)
    if (
      Math.max(Math.abs(next.x - p.x), Math.abs(next.y - p.y)) === 1 &&
      facing(p, next) === status.facing
    ) {
      moving = next
      const diagonal = p.x !== next.x && p.y !== next.y
      const track = diagonal
        ? (timing.diagonalSteps ?? Math.round((d.driveSteps * DIAGONAL) / CELL))
        : d.driveSteps
      credit = Math.round((status.driveCarry * (diagonal ? DIAGONAL : CELL)) / track)
    }
  }
  if (!moving) return { moving, travel: 0 }
  const deck = cellKey(width, moving)
  const base =
    rules.strategy && bridgeDamage?.[deck] === rules.strategy.bridgeStrength
      ? rules.map.match?.underDeck?.[deck]?.[0]
      : undefined
  const unit = rules.units[e.type]!
  const cost = stepCost(
    p,
    moving,
    base ? (rules.terrain[base]![unit.movement] ?? 0) : terrainSpeed(rules, unit.movement, moving),
    !!timing && (unit.movement === 'hover' || (d?.group === 'infantry' && unit.movement !== 'air')),
  )
  return { moving, travel: travelPermille(credit, cost) }
}

// Interpolate a moving vehicle in leptons for range checks. The caller
// retains its occupied cell for pathfinding and damage notifications.
export function movingCenter(w: GameWorld, e: ReadActor) {
  const p = position(e)
  const { moving, travel } = observedTravel(w.rules, e, w.globals.economy?.bridgeDamage)
  if (!moving) return p
  const t = Math.round((travel * 256) / 1000) / 256
  const dx = moving.x - p.x,
    dy = moving.y - p.y
  const drift = e.parts.service?.hover?.steering?.drift ?? 0
  const lateral = drift ? Math.round((drift * (dx && dy ? Math.SQRT1_2 : 1)) / 100) / 256 : 0
  return { x: p.x + t * dx - lateral * dy, y: p.y + t * dy + lateral * dx }
}
