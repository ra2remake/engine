import { partners } from './strategy.js'
import { initialService } from './strategy.js'
import type { Strategy, MatchOptions, Economy, Service } from './strategy.js'
import type { Clause } from '../../packages/mod-api/triggers.js'
import type { DeepReadonly } from '../../packages/contracts/data.js'
import type { Entity, Schema } from '../../packages/simulation/world.js'
import type { World } from '../../packages/simulation/world.js'

// 100 subunits per lepton avoid early truncation of fractional-cell ranges.
export const CELL = 25600
export const PARACHUTE_TICKS = 120
export const DIAGONAL = 36204
export type Point = { x: number; y: number; under?: true }
export type Spawn = Point & {
  neutral?: string
  type: string
  owner: number
  health?: number
  subcell?: number
}
export interface Weapon {
  damage: number
  mode: 'damage' | 'control'
  unlimited: boolean
  rof: number
  range: number
  speed: number
  radius: number
  edgePercent: number
  verses: Record<string, number>
}
export interface Unit {
  hp: number
  armor: string
  cost: number
  sight: number
  speed: number
  movement: string
  immune: boolean
  windup: number
  weapons: string[]
  thresholds: number[]
  rateUp: number
  rateDown: number
  tags: string[]
}

export interface Terrain {
  [movement: string]: number
}
export interface Trigger {
  id: string
  on: Clause
  when: Clause[]
  actions: Clause[]
  once: boolean
  delay: number
  enabled: boolean
  priority: number
}
export interface Board {
  id: string
  tiles: string[]
  width: number
  height: number
  players: number[]
  spawns: Spawn[]
  zones: Record<string, Point>
  triggers: Trigger[]
  scoreLimit: number
  eliminate: boolean
  diagonal: boolean
  levels?: string[]
  match?: MatchOptions
}
export interface Rules {
  strategy?: Strategy
  behaviors?: Record<string, { player?: string; neutral?: string }>
  triggerFingerprint: string
  units: Record<string, Unit>
  weapons: Record<string, Weapon>
  terrain: Record<string, Terrain>
  overload: { count: number; damage: number; interval: number }[]
  tickRate: number
  map: Board
}
export type Order =
  | { kind: 'move'; destination: Point }
  | { kind: 'attack'; target: number; force?: true }
  | { kind: 'bombard'; destination: Point; obstacle?: true }
  | { kind: 'idle' }
export interface Parts {
  position: Point
  health: { hp: number }
  service?: Service
  missile?: { from: Point; launch: number; shot: Shell }
  motor: { credit: number; next: Point | null }
  order: Order
  weapon: { readyAt: number; fireAt: number | null; heat: number }
  control: {
    controller: number | null
    originalOwner: number
    links: number[]
    overloadAt: number | null
  }
}
export interface Shell extends Point {
  source: number
  owner: number
  weapon: string
  due: number
  target?: number
  intended?: number
  fragment?: true
  deathExplosion?: true
  special?: 'storm' | 'strike' | 'control'
  multiplier?: number
  air?: boolean
}
export interface Globals {
  economy?: Economy
  shots: Shell[]
  scores: Record<number, number>
  flags: Record<string, number>
  triggers: Record<string, { enabled: boolean; count: number; due?: number }>
  winners: number[]
}
export interface Tactics extends Schema {
  rules: Rules
  parts: Parts
  globals: Globals
}
export type GameWorld = World<Tactics>
export type Actor = Entity<Tactics>
export type ReadRules = DeepReadonly<Rules>
export type ReadActor = DeepReadonly<Actor>
export const position = (e: ReadActor) => e.parts.position
export const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y
export const distanceSquared = (a: Point, b: Point) => ((a.x - b.x) ** 2 + (a.y - b.y) ** 2) * CELL * CELL
export const inside = (b: { width: number; height: number }, p: Point) =>
  p.x >= 0 && p.y >= 0 && p.x < b.width && p.y < b.height
export function facing(from: Point, to: Point) {
  const x = to.x - from.x,
    y = to.y - from.y
  if (Math.abs(x) * 2 < Math.abs(y)) return y < 0 ? 0 : 4
  if (Math.abs(y) * 2 < Math.abs(x)) return x > 0 ? 2 : 6
  return y > 0 ? (x > 0 ? 3 : 5) : x > 0 ? 1 : 7
}
export function stage(unit: DeepReadonly<Unit>, heat: number): number {
  const next = unit.thresholds.findIndex((t) => heat < t)
  return next < 0 ? Math.max(0, unit.weapons.length - 1) : next
}
export function weaponFor(rules: ReadRules, actor: ReadActor) {
  const unit = rules.units[actor.type]!
  const id = unit.weapons[stage(unit, actor.parts.weapon.heat)]
  return id ? rules.weapons[id] : undefined
}
export function terrainSpeed(rules: ReadRules, movement: string, p: Point) {
  if (!inside(rules.map, p)) return 0
  if (p.under) {
    const base = rules.map.match?.underDeck?.[p.y * rules.map.width + p.x]
    if (
      !base ||
      rules.map.tiles[p.y]![p.x] !== 'j' ||
      !rules.terrain[base[0]!]?.foot ||
      movement === 'air' ||
      parseInt(rules.map.levels?.[p.y]?.[p.x] ?? '0', 32) - parseInt(base[1]!, 32) < 3
    )
      return 0
    return rules.terrain[base[0]!]![movement] ?? 0
  }
  return rules.terrain[rules.map.tiles[p.y]![p.x]!]![movement] ?? 0
}
export function spawnUnit(w: GameWorld, s: Spawn): Actor {
  const u = w.rules.units[s.type]!
  const delay = w.rules.strategy?.products[s.type]?.camouflageDelay
  return w.spawn(s.type, s.owner, {
    position: { x: s.x, y: s.y },
    health: { hp: s.health === undefined ? u.hp : Math.max(1, Math.floor((s.health * u.hp) / 256)) },
    ...(w.rules.strategy
      ? {
          service: {
            ...initialService(w.rules.strategy.products[s.type]!),
            ...(delay ? { coverAt: w.tick + delay } : {}),
            subcell: w.rules.strategy.products[s.type]!.group === 'infantry' ? (s.subcell ?? 2) : 0,
          },
        }
      : {}),
    motor: { credit: 0, next: null },
    order: { kind: 'idle' },
    weapon: { readyAt: w.tick, fireAt: null, heat: 0 },
    control: { controller: null, originalOwner: s.owner, links: [], overloadAt: null },
  })
}
// Preserve progress separately from route reservations while firing from a standstill.
export function haltForAttack(e: Actor) {
  const { motor, service } = e.parts
  if (service && motor.next && motor.credit)
    service.halt = { from: { ...position(e) }, to: { ...motor.next }, credit: motor.credit }
  stop(e)
}
export function stop(e: Actor) {
  if (e.parts.service) {
    const s = e.parts.service
    s.route = []
    s.goal = ''
    s.retryAt = 0
    delete s.yielding
    if (s.structuralBeam) delete s.structuralBeam
    s.automatic = false
    s.burst = 0
  }
  e.parts.order = { kind: 'idle' }
  e.parts.motor = { credit: 0, next: null }
  e.parts.weapon.fireAt = null
}
// External effects cancel the player's mission. A departure is a physical
// movement out of a foundation. Keep it until the door has been cleared,
// but never carry the former owner's rally orders over to a new controller.
export function interruptOrders(e: Actor) {
  const s = e.parts.service
  if (s) {
    delete s.plan
    delete s.guard
    delete s.retaliation
  }
  if (s?.mission?.kind === 'exit') {
    s.mission.rally = null
    return
  }
  stop(e)
  if (s) s.mission = null
}
export function allied(rules: ReadRules, a: number, b: number) {
  return partners(rules.map.match?.teams, a, b)
}
