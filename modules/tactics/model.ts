import { emptyPost, infantryPost } from './garrison.js'
import { assignedExperience } from './veterancy.js'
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
  /** Mission-file percentages. 100 is veteran, 200 is elite. */
  veterancy?: number
  /** Clockwise, 0 north and 64 east. */
  direction?: number
  /** Initial mission from a map file. Commands replace this state. */
  mission?: 'Guard' | 'Area Guard' | 'Sleep' | 'Move'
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
export interface Spool {
  stage: number
  at: number
  next: number
  active: boolean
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
  eliteThresholds?: number[]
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
  missile?: {
    from: Point
    launch: number
    shot: Shell
    heading?: number
    second?: true
    offset?: Point
    targetHeight?: number
  }
  motor: { credit: number; next: Point | null }
  order: Order
  weapon: { readyAt: number; fireAt: number | null; heat: number; spool?: Spool }
  control: {
    controller: number | null
    warped?: true
    originalOwner: number
    links: number[]
    overloadAt: number | null
  }
}
export interface Shell extends Point {
  source: number
  seat?: number
  owner: number
  weapon: string
  due: number
  target?: number
  intended?: number
  wave?: { from: Point; age: number }
  pursuit?: import('./trajectory.js').Pursuit
  /** A world-space impact point fixed at release, measured in leptons. */
  blast?: import('./trajectory.js').BlastPoint
  fragment?: true
  deathExplosion?: true
  deathDamage?: number
  planeWreck?: true
  special?: 'storm' | 'strike' | 'control' | 'mutate'
  multiplier?: number
  prismCount?: number
  bunkerDamage?: number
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
// A bunker retains the sight of the vehicle standing on its foundation.
// Do not extend its sensors, disguise recognition, or firing range.
export function sightOf(rules: ReadRules, actor: ReadActor) {
  const unit = rules.units[actor.type]!
  const driver = actor.parts.service?.bunker && actor.parts.service.passengers[0]
  return driver ? Math.max(unit.sight, rules.units[driver.type]!.sight) : unit.sight
}
export function stage(unit: DeepReadonly<Unit>, heat: number): number {
  const next = unit.thresholds.findIndex((t) => heat < t)
  return next < 0 ? Math.max(0, unit.weapons.length - 1) : next
}
export function weaponFor(rules: ReadRules, actor: ReadActor) {
  const unit = rules.units[actor.type]!
  const id = unit.weapons[actor.parts.weapon.spool?.stage ?? stage(unit, actor.parts.weapon.heat)]
  return id ? rules.weapons[id] : undefined
}
export function terrainSpeed(rules: ReadRules, movement: string, p: Point) {
  if (!inside(rules.map, p)) return 0
  if (p.under) {
    const base = rules.map.match?.underDeck?.[p.y * rules.map.width + p.x]
    if (
      !base ||
      rules.map.tiles[p.y]![p.x] !== 'j' ||
      movement === 'air' ||
      parseInt(rules.map.levels?.[p.y]?.[p.x] ?? '0', 32) - parseInt(base[1]!, 32) < 3
    )
      return 0
    return rules.terrain[base[0]!]?.[movement] ?? 0
  }
  return rules.terrain[rules.map.tiles[p.y]![p.x]!]![movement] ?? 0
}
import { initialCloak } from './disguise.js'
export function spawnUnit(w: GameWorld, s: Spawn): Actor {
  const u = w.rules.units[s.type]!
  const delay = w.rules.strategy?.products[s.type]?.camouflageDelay
  const actor = w.spawn(s.type, s.owner, {
    position: { x: s.x, y: s.y, ...(s.under ? { under: true as const } : {}) },
    health: { hp: s.health === undefined ? u.hp : Math.max(1, Math.floor((s.health * u.hp) / 256)) },
    ...(w.rules.strategy
      ? {
          service: {
            ...initialService(w.rules.strategy.products[s.type]!, !!w.rules.strategy.timing),
            ...(w.rules.strategy.timing &&
            (w.rules.strategy.products[s.type]!.airWing ||
              [...u.weapons, w.rules.strategy.products[s.type]!.secondary].some(
                (k) => w.rules.strategy!.weapons[k]?.flight?.course?.initialPitch !== undefined,
              ))
              ? { deckPhase: w.tick % 10 }
              : {}),
            ...(u.tags.includes('stealth') && w.rules.strategy.timing
              ? initialCloak(
                  w.tick,
                  w.rules.strategy.cloakingStages ?? 9,
                  w.rules.strategy.products[s.type]!.cloakingSpeed ?? 1,
                )
              : {}),
            ...(s.mission === 'Guard' && w.rules.strategy.timing
              ? {
                  scanAfter: w.tick + 45,
                  ...(u.tags.includes('default-area-guard') ? { guard: false } : {}),
                }
              : {}),
            ...(s.mission === 'Move' && w.rules.strategy.timing
              ? { scanAfter: w.tick + 45, guard: u.tags.includes('default-area-guard') }
              : {}),
            ...(s.mission === 'Area Guard' ? { guard: true as const, scanAfter: w.tick + 45 } : {}),
            ...(s.mission === 'Sleep' ? { sleeping: true as const } : {}),
            ...(s.veterancy
              ? assignedExperience(s.veterancy, Math.max(1, u.cost) * w.rules.strategy.veteranRatio)
              : {}),
            ...(s.direction !== undefined
              ? {
                  facing: ((s.direction + 16) >>> 5) & 7,
                  ...(w.rules.strategy.products[s.type]!.turnRate ? { hull: s.direction } : {}),
                }
              : {}),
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
  if (infantryPost(w.rules, s.type)) emptyPost(w, actor)
  return actor
}
// Preserve progress separately from route reservations while firing from a standstill.
export function haltForAttack(e: Actor) {
  const { motor, service } = e.parts
  if (service && motor.next && motor.credit)
    service.halt = { from: { ...position(e) }, to: { ...motor.next }, credit: motor.credit }
  const pivot = service?.bow
  stop(e)
  if (service && pivot !== undefined) service.bow = pivot
}
// Preserve the sub-cell position when switching from continuous roof
// flight to a normal route. The first stride blends it into the new path.
export function leaveRoof(e: Actor) {
  const f = e.parts.service?.flight
  if (!f?.disc) return
  const p = position(e),
    x = f.disc.x - p.x * 256,
    y = f.disc.y - p.y * 256
  if (x || y) f.origin = { x, y }
  delete f.disc
}
export function stop(e: Actor) {
  if (e.parts.service) {
    const s = e.parts.service
    s.route = []
    s.goal = ''
    s.retryAt = 0
    delete s.yielding
    delete s.throttle
    delete s.driveTurn
    delete s.bow
    delete s.sleeping
    delete s.ascendAt
    delete s.guardAt
    delete s.deckReady
    delete s.hoverThrottle
    if (s.flight) {
      delete s.flight.steering
      leaveRoof(e)
    }
    if (s.structuralBeam) delete s.structuralBeam
    if (s.prismHelpers) delete s.prismHelpers
    if (s.chargeTarget) delete s.chargeTarget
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
