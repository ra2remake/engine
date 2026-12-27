import type { GameWorld, Actor, Point } from './model.js'
import { nearestBridge } from './interaction.js'
import { position, stop, terrainSpeed } from './model.js'
import { surface, invalidateSurface, landedEmplacement, level, pointKey, service, spec } from './base.js'
import { flightState } from './flight.js'
import { fatalImpact } from './displacement.js'
import { check, integer } from '../../packages/contracts/data.js'

export interface Span {
  group: number
  keys: number[]
}

// A section is one transverse cut of a connected deck. The reference map
// adapter supplies cell indices; no particular terrain code is reserved.
export function bridgeSections(width: number, height: number, keys: unknown[]) {
  const unused = new Set(keys.map((k) => integer(k, 'bridge tile', 0, width * height - 1)))
  check(unused.size === keys.length, 'DUPLICATE_BRIDGE_TILE')
  const parts: Record<number, Span> = {}
  for (const start of unused) {
    unused.delete(start)
    const group = [start]
    let left = width,
      right = 0,
      top = height,
      bottom = 0
    for (let i = 0; i < group.length; i++) {
      const k = group[i]!,
        x = k % width,
        y = Math.floor(k / width)
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x)
      bottom = Math.max(bottom, y)
      for (const next of [k - width, k + width, x > 0 ? k - 1 : -1, x + 1 < width ? k + 1 : -1]) {
        if (unused.delete(next)) group.push(next)
      }
    }
    const horizontal = right - left >= bottom - top
    const sections = new Map<number, number[]>()
    for (const k of group) {
      const i = horizontal ? k % width : Math.floor(k / width)
      if (!sections.has(i)) sections.set(i, [])
      sections.get(i)!.push(k)
    }
    for (const cells of sections.values()) {
      cells.sort((a, b) => a - b)
      for (const k of cells) parts[k] = { group: start, keys: cells }
    }
  }
  return parts
}

// Several tiles across the road share one health pool. Hit each
// neighbouring section at most once, even on a three-tile-wide bridge.
export function damageDeckAround(w: GameWorld, at: Point, damage: number, source: number) {
  const { width, match } = w.rules.map
  const deck = match!.bridges
  const center = deck[pointKey(w, at)]
  if (!center || at.under) return
  const seen = new Set([center.keys[0]!])
  damageDeck(w, at, damage, source)
  for (let y = at.y - 1; y <= at.y + 1; y++)
    for (let x = at.x - 1; x <= at.x + 1; x++) {
      if (x < 0 || x >= width) continue
      const next = deck[y * width + x]
      if (!next || next.group !== center.group || seen.has(next.keys[0]!)) continue
      seen.add(next.keys[0]!)
      damageDeck(w, { x, y }, Math.floor(damage / 2), source)
    }
}

export function damageDeck(w: GameWorld, at: Point, damage: number, source: number) {
  const strength = w.rules.strategy!.bridgeStrength
  const key = pointKey(w, at),
    part = w.rules.map.match!.bridges[key]
  if (w.rules.map.match!.solidBridges || !strength || !part || damage <= 0) return
  const total = w.globals.economy!.bridgeDamage
  if (total[key] === strength) return
  const value = Math.min(strength, (total[key] ?? 0) + damage)
  for (const k of part.keys) total[k] = value
  if (value < strength) return
  collapse(w, new Set(part.keys), source)
}

// A bridge can disappear or return underneath a hovering aircraft.
// Rebase its clearance so the absolute altitude doesn't jump four levels.
function rebaseAircraft(w: GameWorld, e: Actor, repair: boolean) {
  const p = position(e),
    s = service(e),
    jet = spec(w, e).jumpjet
  if (!jet || s.parked || !w.rules.map.match!.underDeck?.[pointKey(w, p)]) return
  const rise = (level(w.rules, p) - level(w.rules, { ...p, under: true })) * 104
  if (!rise) return
  const f = flightState(s, jet)
  f.height = Math.max(1, f.height + (repair ? -rise : rise))
}

function collapse(w: GameWorld, broken: Set<number>, source: number) {
  invalidateSurface(w)
  const width = w.rules.map.width
  const seen = new Set<number>()
  for (const k of broken) {
    const keys = w.rules.map.match!.bridges[k]!.keys
    const middle = keys[Math.floor(keys.length / 2)]!
    if (seen.has(middle)) continue
    seen.add(middle)
    w.emit('bridge:collapsed', {
      x: middle % width,
      y: Math.floor(middle / width),
      source,
      owner: w.get(source)?.owner ?? 0,
    })
  }
  for (const unit of w.entities()) {
    const order = unit.parts.order
    if (order.kind === 'bombard' && broken.has(pointKey(w, order.destination))) stop(unit)
    const def = w.rules.units[unit.type]!
    if (service(unit).lift || !broken.has(pointKey(w, position(unit)))) continue
    if (def.movement === 'air' && !landedEmplacement(w.rules, unit)) {
      rebaseAircraft(w, unit, false)
      continue
    }
    if (position(unit).under) {
      delete unit.parts.position.under
      continue
    }
    fatalImpact(w, unit, source)
  }
  resetPaths(w, broken, false)
}
function resetPaths(w: GameWorld, changed: ReadonlySet<number>, repair: boolean) {
  const rules = surface(w)
  for (const e of w.entities()) {
    const move = w.rules.units[e.type]!.movement
    if (move === 'air' || service(e).lift) continue
    const s = service(e),
      o = e.parts.order
    if (w.rules.map.match!.bridges[pointKey(w, position(e))] && !terrainSpeed(rules, move, position(e))) {
      fatalImpact(w, e, 0)
      continue
    }
    const invalid = (p: Point) =>
      !!w.rules.map.match!.bridges[pointKey(w, p)] && !terrainSpeed(rules, move, p)
    if (o.kind === 'move') {
      // Keep a ship heading for the same water cell while its map key
      // changes from the lower plane to an exposed cell or back again.
      const dest = o.destination
      if (changed.has(pointKey(w, dest))) {
        if (repair && terrainSpeed(rules, move, { ...dest, under: true })) dest.under = true
        else if (!repair && dest.under) delete dest.under
      }
      if (invalid(dest)) stop(e)
    }
    if (s.halt && invalid(s.halt.to)) delete s.halt
    if (e.parts.motor.next && invalid(e.parts.motor.next)) {
      e.parts.motor.next = null
      e.parts.motor.credit = 0
    }
    if (s.route.some((k) => w.rules.map.match!.bridges[k % (rules.map.width * rules.map.height)])) {
      e.parts.motor.next = null
      e.parts.motor.credit = 0
      s.route = []
      s.goal = ''
    }
  }
}

// Charges planted on a hut cut its connected span. Keep both huts usable
// by engineers. Only newly lost sections emit effects and remove occupants.
export function demolishBridge(w: GameWorld, hut: Actor, source: number) {
  const group = nearestBridge(w.rules, position(hut)),
    strength = w.rules.strategy!.bridgeStrength
  if (w.rules.map.match!.solidBridges || group === undefined || !strength) return
  const total = w.globals.economy!.bridgeDamage,
    broken = new Set<number>()
  for (const [key, part] of Object.entries(w.rules.map.match!.bridges)) {
    if (part.group !== group || total[Number(key)] === strength) continue
    total[Number(key)] = strength
    broken.add(Number(key))
  }
  if (broken.size) collapse(w, broken, source)
}

export function nearbyBridge(w: GameWorld, hut: Actor) {
  const damage = w.globals.economy!.bridgeDamage,
    parts = w.rules.map.match!.bridges
  if (!Object.keys(damage).length) return
  const group = nearestBridge(w.rules, position(hut))
  if (group !== undefined && Object.keys(damage).some((k) => parts[Number(k)]?.group === group))
    return group
  return undefined
}
export function restoreDeck(w: GameWorld, hut: Actor, owner: number) {
  const group = nearbyBridge(w, hut)
  if (group === undefined) return
  const damage = w.globals.economy!.bridgeDamage
  // Only a missing section exposes the ground below it. Actors on
  // intact or merely damaged sections must stay on their own plane.
  const replaced = new Set<number>()
  for (const k of Object.keys(damage).map(Number)) {
    if (w.rules.map.match!.bridges[k]?.group !== group) continue
    if (damage[k] === w.rules.strategy!.bridgeStrength) replaced.add(k)
    delete damage[k]
  }
  invalidateSurface(w)
  for (const e of w.entities()) {
    const p = position(e),
      k = pointKey(w, p)
    if (!replaced.has(k) || service(e).lift) continue
    if (w.rules.units[e.type]!.movement === 'air') rebaseAircraft(w, e, true)
    else if (terrainSpeed(w.rules, w.rules.units[e.type]!.movement, { ...p, under: true }))
      e.parts.position.under = true
  }
  resetPaths(w, replaced, true)
  w.emit('bridge:repaired', { owner, entity: hut.id, ...position(hut) })
}
