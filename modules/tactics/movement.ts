import type { Command } from '../../packages/contracts/protocol.js'
import type { System } from '../../packages/simulation/world.js'
import { cellKey, findPath, stepCost } from './path.js'
import type { Actor, GameWorld, Point, ReadActor, ReadRules, Tactics } from './model.js'
import { distanceSquared, inside, position, same, stop, terrainSpeed, weaponFor, CELL } from './model.js'

export function visible(rules: ReadRules, actors: Iterable<ReadActor>, player: number, p: Point) {
  for (const e of actors)
    if (e.owner === player && distanceSquared(position(e), p) <= (rules.units[e.type]!.sight * CELL) ** 2)
      return true
  return false
}

function order(w: GameWorld, c: Command): string | null {
  const { entity, x, y, target } = c.payload
  const actor = typeof entity === 'number' ? w.get(entity) : undefined
  if (!actor || actor.owner !== c.playerId) return 'INVALID_ACTOR'
  const unit = w.rules.units[actor.type]!
  if (c.type === 'order:move') {
    if (
      !unit.speed ||
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      !inside(w.rules.map, { x, y }) ||
      !terrainSpeed(w.rules, unit.movement, { x, y })
    )
      return 'INVALID_DESTINATION'
    const old = actor.parts.order
    if (old.kind === 'move' && same(old.destination, { x, y })) return null
    stop(actor)
    if (!same(position(actor), { x, y })) actor.parts.order = { kind: 'move', destination: { x, y } }
  } else if (c.type === 'order:attack') {
    const victim = typeof target === 'number' ? w.get(target) : undefined
    if (
      !victim ||
      victim.owner === actor.owner ||
      !visible(w.rules, w.entities(), actor.owner, position(victim))
    )
      return 'INVALID_TARGET'
    const weapon = weaponFor(w.rules, actor)
    if (!weapon) return 'UNARMED'
    const def = w.rules.units[victim.type]!
    if (
      !weapon.verses[def.armor] ||
      (weapon.mode === 'control' && (def.immune || victim.parts.control.controller !== null))
    )
      return 'IMMUNE'
    const old = actor.parts.order
    if (old.kind === 'attack' && old.target === victim.id) return null
    stop(actor)
    actor.parts.order = { kind: 'attack', target: victim.id }
  } else stop(actor)
  return null
}
function destination(w: GameWorld, e: Actor): { point: Point; range: number } | undefined {
  const order = e.parts.order
  if (order.kind === 'move') return { point: order.destination, range: 0 }
  if (order.kind === 'attack') {
    const target = w.get(order.target),
      weapon = weaponFor(w.rules, e)
    if (
      target &&
      target.owner !== e.owner &&
      weapon &&
      visible(w.rules, w.entities(), e.owner, position(target))
    ) {
      return { point: position(target), range: weapon.range }
    }
    stop(e)
  }
  return undefined
}

// Searching a complete route again on every sub-cell tick is expensive.
// This cache only stores the first edge for a precise occupancy + request.
// It is lost at restore without changing route selection or stored credit.
interface PlanCache {
  layout: string
  steps: Map<string, Point | null>
}
const caches = new WeakMap<GameWorld, PlanCache>()
function planner(w: GameWorld, occupied: Set<number>) {
  const layout = [...occupied].join(',')
  const previous = caches.get(w)
  if (previous && previous.layout === layout) return previous
  const next = { layout, steps: new Map<string, Point | null>() }
  caches.set(w, next)
  return next
}

export const movement: System<Tactics> = {
  id: 'grid:move',
  version: '1',
  commands: { 'order:move': order, 'order:attack': order, 'order:stop': order },
  update(w) {
    const { map } = w.rules
    const occupied = new Set<number>()
    for (const e of w.entities()) occupied.add(cellKey(map.width, position(e)))
    const cache = planner(w, occupied)
    for (const e of w.entities()) {
      const goal = destination(w, e)
      if (!goal) continue
      const unit = w.rules.units[e.type]!,
        p = position(e),
        motor = e.parts.motor
      if (distanceSquared(p, goal.point) <= goal.range ** 2) {
        motor.next = null
        motor.credit = 0
        if (e.parts.order.kind === 'move') stop(e)
        continue
      }
      e.parts.weapon.fireAt = null
      if (!unit.speed) continue
      const key = [e.id, goal.point.x, goal.point.y, goal.range].join(':')
      if (!cache.steps.has(key)) {
        const first = findPath(w.rules, p, goal.point, unit.movement, occupied, goal.range)?.[0]
        cache.steps.set(key, first ?? null)
      }
      const next = cache.steps.get(key)
      if (!next) {
        motor.credit = 0
        motor.next = null
        continue
      }
      if (motor.next && !same(motor.next, next)) motor.credit = 0
      motor.next = next
      motor.credit += unit.speed
      const cost = stepCost(p, next, terrainSpeed(w.rules, unit.movement, next))
      if (motor.credit < cost) continue
      motor.credit -= cost
      motor.next = null
      cache.steps.clear()
      cache.layout = ''
      occupied.delete(cellKey(map.width, p))
      occupied.add(cellKey(map.width, next))
      e.parts.position = next
      w.emit('unit:moved', { entity: e.id, unit: e.type, owner: e.owner, ...next })
      for (const [zone, at] of Object.entries(map.zones)) {
        if (same(at, next))
          w.emit('zone:entered', { zone, entity: e.id, unit: e.type, owner: e.owner, ...next })
      }
      if (e.parts.order.kind === 'move' && same(next, goal.point)) stop(e)
    }
  },
}
