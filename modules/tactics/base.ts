import { CellMask } from './cell-mask.js'
import { routeKey } from './layers.js'
import { stageDelay, stagePayment } from './timing.js'
import { emptyPost, infantryPost, escapePost } from './garrison.js'
import { parachuteHeight } from './parachute.js'
import { leptonDistance, missilePosition } from './trajectory.js'
import { percentFloor, powerOutput } from './precision.js'
import { copyExperience } from './veterancy.js'
import { DepositSearch } from './deposits.js'
import { building, footprint, siteClear, withinBase, ring } from './foundation.js'
export { footprint, ring, building } from './foundation.js'
import { allied, facing, position, spawnUnit, terrainSpeed, CELL, distanceSquared } from './model.js'
import type { GameWorld, Actor, ReadActor, ReadRules, Point } from './model.js'
import type { PathTerrain } from './path.js'
import type {
  BuildJob,
  Product,
  House,
  Lane,
  Economy,
  Passenger,
  PriceGroups,
  Service,
} from './strategy.js'
import type { DeepReadonly } from '../../packages/contracts/data.js'
import { cellKey, connectedTo } from './path.js'
export type Blueprint = DeepReadonly<Product>
export const tagged = (rules: ReadRules, type: string, tag: string) =>
  rules.units[type]!.tags.includes(tag)
export const spec = (w: GameWorld, e: ReadActor) => w.rules.strategy!.products[e.type]!
export const service = (e: Actor) => e.parts.service!
export const house = (w: GameWorld, id: number) => w.globals.economy!.houses[id]!
export const pointKey = (w: GameWorld, p: Point) => cellKey(w.rules.map.width, p)

// Type membership is stable up to the next spawn or removal. A transform
// replaces the actor. Keep order, and recheck ownership and live component
// state in each phase (a captured airfield can change sides mid-tick).
type Facilities = {
  profiles: Profile[]
  air: Actor[]
  abilities: Actor[]
  refineries: Actor[]
  combatPower: Actor[]
  foundations: Actor[]
  maxWidth: number
  maxHeight: number
  screens: Actor[]
}
export function hasFoundation(w: GameWorld, e: Actor, d = spec(w, e)) {
  return (
    d.group !== 'infantry' &&
    d.group !== 'vehicle' &&
    d.group !== 'naval' &&
    w.rules.units[e.type]!.movement !== 'air'
  )
}
const facilitiesByRoster = new WeakMap<readonly Actor[], Facilities>()
export function facilities(w: GameWorld) {
  const roster = w.roster()
  const cached = facilitiesByRoster.get(roster)
  if (cached) return cached
  const types = profilesFor(w.rules)
  const sites: Facilities = {
    profiles: [],
    air: [],
    abilities: [],
    refineries: [],
    combatPower: [],
    foundations: [],
    maxWidth: 1,
    maxHeight: 1,
    screens: [],
  }
  for (const e of roster) {
    let profile = types.get(e.type)
    if (!profile) types.set(e.type, (profile = actorProfile(w.rules, e.type)))
    sites.profiles.push(profile)
    const d = profile.product
    if (hasFoundation(w, e, d)) {
      sites.foundations.push(e)
      sites.maxWidth = Math.max(sites.maxWidth, d.width)
      sites.maxHeight = Math.max(sites.maxHeight, d.height)
    }
    if (d.gapRadius) sites.screens.push(e)
    if (d.special || d.abilityKey) sites.abilities.push(e)
    if (profile.airfield) sites.air.push(e)
    if (profile.refinery) sites.refineries.push(e)
    // Targeting and combat query only power balance, sonar, satellite
    // and robot control. A captured lab can change its grant mid-tick.
    if (
      d.power ||
      d.extraPower ||
      d.psychicDetectionRadius ||
      d.grants.length ||
      e.parts.service?.grant ||
      e.type === 'satellite' ||
      e.type === 'robot-control' ||
      d.provides.includes('satellite') ||
      d.provides.includes('robot-control')
    )
      sites.combatPower.push(e)
  }
  facilitiesByRoster.set(roster, sites)
  return sites
}

// Foundations are stationary until a spawn, transformation or removal.
// Cache by roster, never by tick. Read owner and wall damage at use time.
const byCell = new WeakMap<readonly Actor[], Map<number, Actor>>()
export function structureAt(w: GameWorld, key: number) {
  const sites = facilities(w).foundations
  let cells = byCell.get(sites)
  if (!cells) {
    cells = new Map()
    for (const site of sites) cells.set(pointKey(w, position(site)), site)
    byCell.set(sites, cells)
  }
  return cells.get(key)
}

// Map heights are single base-32 digits. Most terrain is below level ten.
export function level(rules: Pick<PathTerrain, 'map'>, p: Point) {
  const { map } = rules
  const digit = p.under ? map.match?.underDeck?.[p.y * map.width + p.x]?.[1] : map.levels?.[p.y]?.[p.x]
  if (digit === undefined) return 0
  const height = digit.charCodeAt(0) - 48
  return height >= 0 && height <= 9 ? height : parseInt(digit, 32)
}
// Adjacent interactions stay on the same side of a raised bridge. The
// movement-specific terrain check still decides whether the base is usable.
export function sameLayer(rules: ReadRules, from: Point, at: Point): Point {
  return rules.map.tiles[at.y]?.[at.x] === 'j' && level(rules, at) > level(rules, from) + 1
    ? { ...at, under: true }
    : at
}
// A missile on its rail has a visible tilt and height, but does not
// yet count as a flying contact for targeting or airburst damage.
export function onRail(w: GameWorld, e: ReadActor) {
  const missile = e.parts.missile
  if (!missile) return false
  const arm = w.rules.strategy!.weapons[missile.shot.weapon]!
  return arm.flight?.course?.initialPitch !== undefined && w.tick <= missile.launch + (arm.windup ?? 0)
}
export function airHeight(w: GameWorld, e: Actor) {
  if (e.parts.missile) return missilePosition(w.rules, e, w.tick).lift ?? 0
  const s = service(e),
    timing = w.rules.strategy!.timing
  if (s.lift?.course) return s.lift.course.height
  if (timing?.parachuteMaxFallRate && s.droppingUntil && s.droppingUntil > w.tick)
    return parachuteHeight(timing, s.droppingUntil - w.tick)
  return s.flight?.height ?? spec(w, e).jumpjet?.height ?? timing?.flightLevel ?? 0
}
export const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(n, b))
export function nearest(origin: Point, anchor: Point, d: Pick<Product, 'width' | 'height'>): Point {
  if (anchor.under) return { x: anchor.x, y: anchor.y, under: true }
  return {
    x: clamp(origin.x, anchor.x, anchor.x + d.width - 1),
    y: clamp(origin.y, anchor.y, anchor.y + d.height - 1),
  }
}
// The force shield checks each allied building's geometric centre,
// including half-cell offsets for even foundations (0x447ac0).
export function withinForceShield(
  rules: ReadRules,
  at: Point,
  anchor: Point,
  d: Pick<Product, 'width' | 'height'>,
  radius: number,
) {
  const x = (anchor.x - at.x) * 256 + (d.width - 1) * 128
  const y = (anchor.y - at.y) * 256 + (d.height - 1) * 128
  const z = (level(rules, anchor) - level(rules, at)) * 104
  return leptonDistance(x, y, z) < radius * 256
}
export function nearActor(w: GameWorld, at: Point, actor: ReadActor) {
  return nearest(at, position(actor), spec(w, actor))
}
export function center(rules: ReadRules, e: ReadActor): Point {
  const d = rules.strategy?.products[e.type],
    p = position(e)
  if (!d) return p
  const x = p.x + Math.floor(d.width / 2)
  const y = p.y + Math.floor(d.height / 2)
  return p.under ? { x, y, under: true } : { x, y }
}
const obstacleKeys = new WeakMap<ReadRules, ReadonlySet<number>>()
// Partial damage cannot affect passability. Collapse and repair invalidate
// both the gap list and the derived terrain in invalidateSurface.
const gapsByDeck = new WeakMap<object, readonly number[]>()
export function brokenDeck(w: GameWorld) {
  const strength = w.rules.strategy!.bridgeStrength,
    damage = w.globals.economy!.bridgeDamage
  const cached = gapsByDeck.get(damage)
  if (cached) return cached
  const keys = Object.keys(damage)
    .map(Number)
    .filter((k) => damage[k]! >= strength)
  gapsByDeck.set(damage, Object.freeze(keys))
  return keys
}
export function lightWall(w: GameWorld, k: number) {
  const type = w.rules.map.match!.obstacles[k]
  return !!type && tagged(w.rules, type, 'light-wall')
}
export function intactObstacle(w: GameWorld, k: number) {
  const type = w.rules.map.match!.obstacles[k]
  const harm = w.globals.economy!.wallDamage[k]
  return !!type && (!harm || harm < w.rules.units[type]!.hp)
}
function terrainKeys(rules: ReadRules) {
  const cached = obstacleKeys.get(rules)
  if (cached) return cached
  const fixed = new Set(Object.keys(rules.map.match!.obstacles).map(Number))
  if (Object.isFrozen(rules)) obstacleKeys.set(rules, fixed)
  return fixed
}
function applyDamage<T extends CellMask | Set<number>>(w: GameWorld, cells: T, gaps: readonly number[]) {
  for (const key of Object.keys(w.globals.economy!.wallDamage)) {
    const k = Number(key)
    if (!intactObstacle(w, k)) cells.delete(k)
  }
  for (const k of gaps) if (!w.rules.map.match?.underDeck?.[k]) cells.add(k)
  return cells
}
export function collapsed(w: GameWorld, gaps = brokenDeck(w)) {
  return applyDamage(w, new Set(terrainKeys(w.rules)), gaps)
}
// Rebuild the dynamic layer for every survey. Only the original
// terrain is immutable; a wall or bridge can change during a tick.
const terrainMasks = new WeakMap<ReadRules, CellMask>()
export function groundMask(w: GameWorld, gaps = brokenDeck(w)) {
  let seed = terrainMasks.get(w.rules)
  if (!seed) {
    const { width, height } = w.rules.map
    seed = CellMask.empty(width * height)
    for (const k of terrainKeys(w.rules)) seed.add(k)
    if (Object.isFrozen(w.rules)) terrainMasks.set(w.rules, seed)
  }
  return applyDamage(w, seed.copy(), gaps)
}
export function groundSurvey(w: GameWorld, ignore = 0) {
  const cells = groundMask(w)
  visitOccupied(w, ignore, false, (key) => cells.add(key))
  return cells
}
// Balloon hovercraft on a roof approach pass above a parked aircraft
// or one another. They may still be together when the order is cancelled.
export function airborneBalloon(rules: ReadRules, e: ReadActor) {
  const s = e.parts.service
  return !!(
    s?.flight?.height &&
    !s.parked &&
    !s.flight.departing &&
    rules.strategy?.products[e.type]?.jumpjet?.balloon
  )
}
// Landed transports and deployed gunships reserve the ground cell as
// well as the air slot needed to take off. Aircraft inside a factory or
// on a pad share the building's foundation instead.
export function landedEmplacement(rules: ReadRules, e: ReadActor) {
  const s = e.parts.service
  if (s?.parked && !s.flight?.departing && !s.takeoff && tagged(rules, e.type, 'transport'))
    return !!rules.strategy?.products[e.type]?.jumpjet
  return (
    !!(s?.deployed || (s?.deployment?.reverse && s.parked)) && tagged(rules, e.type, 'deploy-to-land')
  )
}
type CellSpan = { first: number; last: number }
export function visitOccupied(
  w: GameWorld,
  ignore: number,
  air: boolean,
  add: (key: number, id: number) => void,
  span?: CellSpan,
) {
  const { width } = w.rules.map
  for (const e of w.roster()) {
    if (e.id === ignore || e.parts.missile) continue
    const origin = pointKey(w, position(e))
    if (span && origin > span.last) continue
    const d = w.rules.strategy?.products[e.type]
    // Include the whole footprint when any part can touch the requested
    // interval. An anchor in an earlier row can still obstruct an exit.
    if (span && origin + (d ? (d.height - 1) * width + d.width - 1 : 0) < span.first) continue
    if (e.parts.service?.lift || e.parts.service?.mineRestUntil !== undefined) continue
    if ((w.rules.units[e.type]!.movement === 'air') !== air && (air || !landedEmplacement(w.rules, e)))
      continue
    if (!d || d.width * d.height === 1) add(routeKey(width, w.rules.map.height, position(e)), e.id)
    else
      for (let y = 0; y < d.height; y++)
        for (let x = 0; x < d.width; x++) add(origin + y * width + x, e.id)
  }
}
export function occupiedCells(w: GameWorld, ignore = 0, air = false, span?: CellSpan) {
  const set = air ? new Set<number>() : collapsed(w)
  visitOccupied(w, ignore, air, (key) => set.add(key), span)
  return set
}
// A player may ignore a departing factory or the approaching unit
// itself, never another actor in the same cell. Entity ids start at 1.
// Keep terrain, overlapping footprints and reservations blocked for all.
export class Occupants {
  private readonly cells: CellMask
  // Only cells held by one actor have an entry in owners.
  private readonly owners = new Map<number, number>()
  constructor(w: GameWorld, air = false) {
    const { width, height } = w.rules.map
    this.cells = air ? CellMask.empty(width * height) : groundMask(w)
    const { cells, owners } = this
    visitOccupied(w, 0, air, (key, id) => {
      if (cells.has(key)) owners.delete(key)
      else {
        cells.add(key)
        owners.set(key, id)
      }
    })
  }
  reserve(key: number) {
    this.cells.add(key)
    this.owners.delete(key)
  }
  excluding(ignore: number) {
    const { cells, owners } = this
    return {
      has(key: number) {
        return cells.has(key) && owners.get(key) !== ignore
      },
    }
  }
  keys() {
    return this.cells[Symbol.iterator]()
  }
}

export function findExit(
  w: GameWorld,
  at: Point,
  type: string,
  box = { width: 1, height: 1 },
  max = 6,
  ignore = 0,
  search?: DepositSearch,
) {
  const movement = w.rules.units[type]!.movement
  const cells = occupiedCells(w, ignore, movement === 'air')
  const floor = surface(w)
  const { width, height } = floor.map
  const miner = tagged(w.rules, type, 'miner') && !tagged(w.rules, type, 'worker')
  const nearby = miner ? (search ?? DepositSearch.forPhase(w)).nearest(at, cells, 64) : []
  const access = nearby.length ? connectedTo(floor, movement, nearby, cells) : null
  let fallback: Point | null = null
  for (let r = 1; r <= max; r++) {
    const points = [...ring(at, box.width, box.height, r)].sort(
      (a, b) =>
        distanceSquared(a, { x: at.x + Math.floor(box.width / 2), y: at.y + box.height }) -
        distanceSquared(b, { x: at.x + Math.floor(box.width / 2), y: at.y + box.height }),
    )
    for (const candidate of points) {
      const p = movement === 'air' ? candidate : sameLayer(floor, at, candidate)
      if (!terrainSpeed(floor, movement, p) || cells.has(routeKey(width, height, p))) continue
      if (!access || access(p)) return p
      fallback ??= p
    }
  }
  return fallback
}
export interface Network {
  supply: number
  demand: number
  low: boolean
  radar: boolean
  providers: Set<string>
  costBonus?: PriceGroups[]
  purifiers: number
  psychic?: ReadActor[]
  care: { hospital: number; workshop: number }
  counts: Map<string, number>
  factories: Map<Lane, ReadActor[]>
  pads: number
  aircraft: number
  recovering: boolean
  disabledBuildings?: boolean
}
// Both the house network and spectator power meters use the current
// hit points and garrison. A meter does not need to rebuild the tech tree.
export function suppliedPower(
  rules: ReadRules,
  e: ReadActor,
  d: Blueprint,
  def: ReadRules['units'][string],
) {
  const bonus =
    d.extraPower && (def.tags.includes('bio') || def.tags.includes('unit-absorb'))
      ? e.parts.service!.passengers.length * d.extraPower
      : 0
  if (rules.strategy!.timing) {
    const output = Math.max(0, d.power) + Math.max(0, bonus)
    return output ? powerOutput(output, e.parts.health.hp, def.hp) : 0
  }
  return d.power > 0 ? Math.ceil(((d.power + bonus) * e.parts.health.hp) / def.hp) : 0
}
// A house can own thousands of units that affect its type counts and
// prerequisites but supply no electricity, factories, radar or bonuses.
// Only classify immutable rules. Health, grants and disabling stay live.
export function spatialProfile(rules: ReadRules, type: string) {
  const product = rules.strategy!.products[type]!,
    unit = rules.units[type]!
  return {
    width: product.width,
    height: product.height,
    sight: Math.max(unit.sight, product.sensors, product.detectDisguiseRange ?? 0),
    launcher: unit.tags.includes('superweapon'),
    satellite: unit.tags.includes('satellite'),
    screen: !!product.gapRadius,
    air: unit.movement === 'air',
  }
}
function actorProfile(rules: ReadRules, type: string) {
  const product = rules.strategy!.products[type]!
  const unit = rules.units[type]!
  const radar = unit.tags.includes('radar')
  const manual = unit.tags.includes('manual-fire'),
    charger = unit.tags.includes('charger')
  const recovering = unit.tags.includes('mcv') || unit.tags.includes('yard')
  return {
    product,
    unit,
    radar,
    recovering,
    spatial: spatialProfile(rules, type),
    manual,
    charger,
    unarmed: !unit.weapons.length && !product.secondary,
    periodic: !!unit.weapons.length && !manual && !charger,
    areaGuard: unit.tags.includes('default-area-guard'),
    opportunity: unit.tags.includes('opportunity'),
    turret: unit.tags.includes('turret'),
    chrono: unit.tags.includes('chronojump'),
    worker: unit.tags.includes('worker'),
    robot: unit.tags.includes('robot'),
    airfield: product.producers.includes('aircraft') || unit.tags.includes('airport-bound'),
    refinery: building(product) && !product.worker && unit.tags.includes('refinery'),
    plain:
      !product.power &&
      !product.extraPower &&
      !product.costBonus &&
      !product.psychicDetectionRadius &&
      !product.provides.length &&
      !product.producers.length &&
      !radar &&
      !recovering,
  }
}
type Profile = ReturnType<typeof actorProfile>
const byRules = new WeakMap<ReadRules, Map<string, Profile>>()
function profilesFor(rules: ReadRules) {
  let types = byRules.get(rules)
  if (!types) {
    types = new Map()
    if (Object.isFrozen(rules)) byRules.set(rules, types)
  }
  return types
}
export function network(
  rules: ReadRules,
  entities: Iterable<ReadActor>,
  h: DeepReadonly<House>,
  id: number,
  tick: number,
): Network {
  const providers = new Set(h.spyTech),
    counts = new Map<string, number>(),
    factories = new Map<Lane, ReadActor[]>()
  const front = rules.map.match?.front
  if (front && !front.bases.some((b) => b.owner === id)) {
    for (const tier of front.tiers) {
      if (tick < tier.at) break
      for (const unit of tier.units) providers.add('grant-' + unit)
      for (const unit of tier.exclusive[h.country] ?? []) providers.add('grant-' + unit)
    }
  }
  const strategy = rules.strategy!
  const types = profilesFor(rules)
  const independent = new Set<string>()
  let costBonus: PriceGroups[] | undefined
  let psychic: ReadActor[] | undefined
  let supply = 0,
    demand = 0,
    purifiers = 0,
    care = { hospital: 0, workshop: 0 },
    radar = false,
    pads = 0,
    aircraft = 0,
    disabledBuildings = false,
    recovering = false
  for (const e of entities) {
    if (e.owner !== id || e.parts.missile || e.parts.service?.wing) continue
    let profile = types.get(e.type)
    if (!profile) types.set(e.type, (profile = actorProfile(rules, e.type)))
    const { product: d, unit: def } = profile
    const s = e.parts.service!
    counts.set(e.type, (counts.get(e.type) ?? 0) + 1)
    if (d.group === 'aircraft' && !s.sortie) aircraft++
    if (s.disabledUntil > tick || s.frozenUntil > tick) {
      if (!def.speed) disabledBuildings = true
      continue
    }
    providers.add(e.type)
    if (profile.plain) {
      if (s.grant) providers.add(s.grant)
      continue
    }
    if (d.power < 0) demand -= d.power
    if (d.power > 0 || d.extraPower) supply += suppliedPower(rules, e, d, def)
    // HouseClass::RecalculateCostMultipliers (0x50BF60) accumulates
    // the five factors, including plants without power.
    if (d.costBonus) (costBonus ??= []).push(d.costBonus)
    if (d.psychicDetectionRadius && building(d) && !s.sale && (s.buildUntil ?? 0) <= tick)
      (psychic ??= []).push(e)
    for (const p of d.provides) {
      providers.add(p)
      if (p === 'purifier') purifiers++
      if (p === 'hospital' || p === 'workshop') care[p]++
      // A spy satellite reveals the map even in low power. An ordinary
      // powered provider in a custom ruleset still follows its grid.
      if (!d.powered || (p === 'satellite' && def.tags.includes('satellite'))) independent.add(p)
    }
    if (s.grant) providers.add(s.grant)
    for (const lane of d.producers) {
      let list = factories.get(lane)
      if (!list) factories.set(lane, (list = []))
      if (h.primary?.[lane] === e.id) list.unshift(e)
      else list.push(e)
      if (lane === 'aircraft') pads += d.pads?.length ?? Math.min(d.width * d.height, d.occupants || 4)
    }
    if (profile.radar) radar = true
    if (profile.recovering) recovering = true
  }
  const low = h.blackout > tick || demand > supply
  if (low) {
    if (!independent.has('satellite')) providers.delete('satellite')
    if (!strategy.timing)
      for (const p of ['purifier', 'discount']) if (!independent.has(p)) providers.delete(p)
  }
  return {
    supply: h.blackout > tick ? 0 : supply,
    demand,
    low,
    radar: !!rules.map.match?.alwaysRadar || (radar && !low),
    providers,
    purifiers,
    ...(psychic
      ? {
          psychic: psychic.filter((e) => {
            const d = strategy.products[e.type]!
            return !low || !d.powered || d.power >= 0
          }),
        }
      : {}),
    ...(costBonus ? { costBonus } : {}),
    care,
    counts,
    factories,
    pads,
    aircraft,
    recovering,
    disabledBuildings,
  }
}
function productionPower(rules: ReadRules, grid: Network) {
  const cfg = rules.strategy!
  return grid.low
    ? clamp(
        Math.floor((200 * grid.supply) / Math.max(1, grid.demand)) - 100,
        cfg.lowPowerMin,
        cfg.lowPowerMax,
      )
    : 100
}
export function factoryRate(rules: ReadRules, grid: Network, count: number) {
  let rate = productionPower(rules, grid) * 10
  for (let i = 1; i < count && rate < 20000; i++)
    rate = Math.min(20000, Math.floor((rate * 100) / rules.strategy!.multipleFactory))
  return rate
}

// The observer uses the same step as the factory, without spending credits
// or advancing the timer.
export function productionStep(rules: ReadRules, grid: Network, job: Readonly<BuildJob>, count: number) {
  const cfg = rules.strategy!
  const d = cfg.products[job.type]!
  const full = d.time * 1000
  const timing = d.factoryTiming
  if (timing) {
    const progress = full / timing.stages
    const work = Math.min(full, job.work + progress)
    return {
      ticks: stageDelay(timing, productionPower(rules, grid), count, cfg.multipleFactory),
      work,
      paid: stagePayment(job.cost, work / progress, timing.stages),
    }
  }
  const work = Math.min(full, job.work + factoryRate(rules, grid, count))
  return { ticks: 1, work, paid: Math.floor((job.cost * work) / full) }
}

// The array locates divers directly. This contact follows the live
// powered site, without permanently exploring the surrounding water.
export function psychicSonar(rules: ReadRules, grid: Network, at: Point) {
  return !!grid.psychic?.some((site) => {
    const radius = rules.strategy!.products[site.type]!.sensors
    return radius && distanceSquared(center(rules, site), at) <= (radius * CELL) ** 2
  })
}
export const gridFor = (w: GameWorld, id: number, actors = w.roster()) =>
  network(w.rules, actors, house(w, id), id, w.tick)
// Compute all owners at a phase boundary in entity order. Membership can
// change during production, capture, combat or deployment, so a later
// phase takes its own fresh reading.
export function powerGrids(w: GameWorld, roster = w.roster()) {
  const groups: Actor[][] = []
  for (const id of w.state.players) groups[id] = []
  for (const e of roster) if (e.owner) groups[e.owner]!.push(e)
  const grids = new Map<number, Network>()
  for (const id of w.state.players) grids.set(id, network(w.rules, groups[id]!, house(w, id), id, w.tick))
  return grids
}

export function eligibleFactories(
  rules: ReadRules,
  h: DeepReadonly<House>,
  grid: Network,
  product: Blueprint | string,
) {
  const d = typeof product === 'string' ? rules.strategy!.products[product]! : product
  if (d.group === 'civilian') return []
  const factories = grid.factories.get(d.group)
  if (!factories) return []
  const granted =
    typeof product === 'string'
      ? grid.providers.has('grant-' + product)
      : [...grid.providers].some(
          (token) => token.startsWith('grant-') && rules.strategy!.products[token.slice(6)] === d,
        )
  return factories.filter((e) => {
    if (!d.faction || granted) return true
    const side = rules.strategy!.products[e.type]!.faction
    return side === d.faction || (!side && h.faction === d.faction)
  })
}
// Group bonuses in compiled rules are exact millionths. Stack before
// flooring the final cost (0x711F00). Discounts leave build times alone.
function discounted(amount: number, group: keyof PriceGroups, plants: PriceGroups[]) {
  const scale = 1000000
  if (plants.length === 1) {
    const product = amount * plants[0]![group]
    if (Number.isSafeInteger(product)) return Math.min(100000000, Math.floor(product / scale))
  }
  let numerator = BigInt(amount),
    denominator = 1n
  for (const plant of plants) {
    const factor = plant[group]
    if (!factor) return 0
    if (factor === scale) continue
    numerator *= BigInt(factor)
    denominator *= BigInt(scale)
  }
  return Math.min(100000000, Number(numerator / denominator))
}
export function price(rules: ReadRules, grid: Network, type: string, splitBonus = true): number {
  const cost = rules.units[type]!.cost,
    d = rules.strategy!.products[type]!
  // FreeUnit is included in the quoted price. Industrial Plants discount
  // the vehicle, not the entire refinery. Truncate the two parts separately.
  // The explicit Soylent and the build timer are independent of this quote.
  if (
    splitBonus &&
    d.bonus &&
    rules.strategy!.timing &&
    (d.group === 'structure' || d.group === 'defense')
  ) {
    const shell = Math.max(0, cost - rules.units[d.bonus]!.cost)
    const structure = grid.costBonus ? discounted(shell, d.group, grid.costBonus) : shell
    return Math.min(100000000, structure + price(rules, grid, d.bonus, false))
  }
  if (grid.costBonus && d.group !== 'civilian') {
    const group = d.group === 'naval' ? 'vehicle' : d.group
    return discounted(cost, group, grid.costBonus)
  }
  return (d.group === 'vehicle' || d.group === 'naval') && grid.providers.has('discount')
    ? Math.floor((cost * rules.strategy!.industrialCost) / 100)
    : cost
}
export function saleRefund(rules: ReadRules, e: ReadActor, grid: Network) {
  const unit = rules.units[e.type]!,
    strategy = rules.strategy!,
    d = strategy.products[e.type]!
  if (unit.tags.includes('wall')) return 0
  if (!strategy.timing)
    return Math.floor((unit.cost * e.parts.health.hp * strategy.refund) / (unit.hp * 100))
  // 0x70ADA0 -> 0x711F60. PlayerControl uses RefundPercent only
  // without an explicit Soylent. Damage does not reduce either value.
  if (d.recycleValue) return d.recycleValue
  const base = Math.max(0, unit.cost - (d.bonus ? rules.units[d.bonus]!.cost : 0))
  const group = d.group === 'naval' ? 'vehicle' : d.group === 'civilian' ? 'structure' : d.group
  return percentFloor(grid.costBonus ? discounted(base, group, grid.costBonus) : base, strategy.refund)
}
// Re-evaluate structural prerequisites without counting a queued item
// against its own build limit or parking space.
export function productionDependency(
  rules: ReadRules,
  h: DeepReadonly<House>,
  grid: Network,
  type: string,
) {
  const d = rules.strategy!.products[type]!
  if (rules.map.match?.front && !grid.providers.has('grant-' + type)) return 'NOT_BUILDABLE'
  if (!d.bypass.some((p) => grid.providers.has(p)) && !grid.providers.has('grant-' + type)) {
    const missing = d.requires.find((group) => !group.some((p) => grid.providers.has(p)))
    if (missing) return 'REQUIRES ' + missing.join('|')
  }
  return eligibleFactories(rules, h, grid, type).length ? null : 'NO_FACTORY'
}
export function requirements(
  rules: ReadRules,
  h: DeepReadonly<House>,
  grid: Network,
  type: string,
  unstarted = true,
): string | null {
  if (!Object.hasOwn(rules.strategy!.products, type)) return 'NOT_BUILDABLE'
  const d = rules.strategy!.products[type]
  if (!d || d.group === 'civilian' || d.tech < 0) return 'NOT_BUILDABLE'
  if (d.tech > rules.map.match!.tech) return 'TECH_LEVEL'
  if (!rules.map.match!.superweapons && d.special && tagged(rules, type, 'superweapon'))
    return 'SUPER_DISABLED'
  const bypass = d.bypass.some((p) => grid.providers.has(p)) || grid.providers.has('grant-' + type)
  if (
    !bypass &&
    ((d.countries.length && !d.countries.includes(h.country)) || d.excluded.includes(h.country))
  )
    return 'COUNTRY'
  // An owned or reserved unique product stays in the sidebar even if
  // its factory or a prerequisite is subsequently destroyed.
  const queue = h.queues[d.group]
  if (d.limit) {
    const already =
      (grid.counts.get(type) ?? 0) + (unstarted ? queue.filter((item) => item.type === type).length : 0)
    if (already >= d.limit) return 'BUILD_LIMIT'
  }
  const missing = productionDependency(rules, h, grid, type)
  if (missing) return missing
  if (d.group === 'aircraft' && grid.aircraft + (unstarted ? queue.length : 0) >= grid.pads)
    return 'NO_PAD'
  return null
}
export function constructionCells(w: GameWorld, ignore = 0) {
  const used = occupiedCells(w, ignore)
  for (const e of w.entities()) {
    const to = e.parts.motor.next
    if (e.id !== ignore && to && w.rules.units[e.type]!.movement !== 'air') used.add(pointKey(w, to))
  }
  for (const k of Object.keys(w.globals.economy!.deposits)) used.add(Number(k))
  for (const p of Object.values(w.globals.economy!.rubble ?? {}))
    for (const tile of footprint(p, w.rules.strategy!.products[p.type]!)) used.add(pointKey(w, tile))
  return used
}
export function placement(
  w: GameWorld,
  owner: number,
  type: string,
  origin: Point,
  ignore = 0,
  deploy = false,
) {
  const d = w.rules.strategy!.products[type]!
  const { levels, tiles, width } = w.rules.map
  const { deposits, bridgeDamage } = w.globals.economy!
  // Test just the proposed foundation. Avoid copying all ore and all
  // occupied cells for every possible origin of a deploying vehicle.
  const blocked = {
    has: (k: number) =>
      !!deposits[k] ||
      intactObstacle(w, k) ||
      (bridgeDamage[k] !== undefined && bridgeDamage[k]! >= w.rules.strategy!.bridgeStrength),
  }
  if (
    !siteClear(
      { levels, tiles, width, terrain: w.rules.terrain },
      d,
      w.rules.units[type]!.movement,
      origin,
      blocked,
    )
  )
    return false
  const overlaps = (p: Point, width = 1, height = 1) =>
    p.x < origin.x + d.width &&
    p.x + width > origin.x &&
    p.y < origin.y + d.height &&
    p.y + height > origin.y
  if (w.globals.economy!.rubble)
    for (const p of Object.values(w.globals.economy!.rubble)) {
      const shape = w.rules.strategy!.products[p.type]!
      if (overlaps(p, shape.width, shape.height)) return false
    }
  let anchored = deploy
  for (const e of w.entities()) {
    const other = spec(w, e),
      p = position(e)
    if (
      !anchored &&
      other.anchor &&
      (e.owner === owner ||
        (w.rules.map.match?.allyBase !== false &&
          allied(w.rules, owner, e.owner) &&
          tagged(w.rules, e.type, 'yard'))) &&
      withinBase(origin, d, p, other)
    )
      anchored = true
    if (
      e.id === ignore ||
      e.parts.service?.mineRestUntil !== undefined ||
      e.parts.service?.lift ||
      (w.rules.units[e.type]!.movement === 'air' && !landedEmplacement(w.rules, e))
    )
      continue
    const to = e.parts.motor.next
    if (overlaps(p, other.width, other.height) || (to && overlaps(to))) return false
  }
  return anchored
}

export function initializeEconomy(w: GameWorld) {
  const options = w.rules.map.match!
  const economy: Economy = {
    houses: {},
    crates: {},
    wallDamage: {},
    bridgeDamage: {},
    hazards: [],
    deposits: {},
    strikes: [],
    scans: [],
  }
  const strength = w.rules.strategy!.bridgeStrength
  if (strength)
    for (const k of options.brokenBridges ?? [])
      for (const cell of options.bridges[k]?.keys ?? []) economy.bridgeDamage[cell] = strength
  for (const player of w.state.players)
    economy.houses[player] = {
      credits: options.front?.bases.some((b) => b.owner === player)
        ? 0
        : options.credits + (options.front?.bonuses[options.countries[player]!]?.credits ?? 0),
      country: options.countries[player]!,
      faction: options.factions[player]!,
      eliminated: false,
      blackout: 0,
      spyTech: [],
      harvested: 0,
      passiveIncome: 0,
      revealUntil: 0,
      killed: 0,
      built: 0,
      queues: { structure: [], defense: [], vehicle: [], infantry: [], aircraft: [], naval: [] },
    }
  for (const field of options.fields) economy.deposits[pointKey(w, field)] = { ...field }
  w.globals.economy = economy
}
export function startMining(e: Actor, target: Point | null = null) {
  service(e).mission = { kind: 'gather', target, returning: false }
  service(e).workAt = 0
}
// Guard tests a parked slave miner's idle timer (0x74082a, 0x744118).
// The manager acts on its own 10-frame cycle after that poll. A direct
// harvest order does not wait for an idle miner to wake up.
export function assignMiner(w: GameWorld, e: Actor) {
  startMining(e)
  const t = w.rules.strategy?.timing
  const mine = t?.slaveMiner
  if (!mine || !spec(w, e).worker) return
  let check = w.tick + 1
  while (check <= w.tick + mine.kickFrameDelay)
    check += (t.guardMissionRate ?? 26) + w.random.below('harvest:guard', 3)
  service(e).workAt = Math.ceil(check / mine.managerRate) * mine.managerRate
}
export function emitUnit(w: GameWorld, owner: number, type: string, p: Point) {
  const e = spawnUnit(w, { ...p, owner, type })
  if (tagged(w.rules, type, 'miner') && !tagged(w.rules, type, 'worker')) assignMiner(w, e)
  w.emit('unit:spawned', { entity: e.id, unit: type, owner, ...p })
  return e
}
export function disembark(
  w: GameWorld,
  e: Actor,
  keepBlocked = true,
  door?: { cell: Point; slot: number; clear?: Point },
) {
  const remaining: Passenger[] = []
  const aboard = service(e).passengers
  const crew = door ? aboard.slice(0, 1) : aboard
  const post = infantryPost(w.rules, e.type)
  const movement = crew[0] && w.rules.units[crew[0].type]!.movement
  // Only ground infantry in the same garrison share an exit. Transports
  // and tank bunkers keep their own unload and blocked-exit behaviour.
  let evacuation: ReturnType<typeof escapePost>
  if (
    post &&
    movement &&
    movement !== 'air' &&
    crew.every(
      (p) =>
        p.owner === crew[0]!.owner &&
        w.rules.units[p.type]!.movement === movement &&
        w.rules.strategy!.products[p.type]!.group === 'infantry',
    )
  ) {
    const taken = occupiedCells(w),
      floor = surface(w),
      at = position(e),
      origin = level(floor, at)
    evacuation = escapePost(at, spec(w, e), (candidate) => {
      const p = sameLayer(floor, at, candidate)
      if (!terrainSpeed(floor, movement, p) || Math.abs(level(floor, p) - origin) > 1) return
      return taken.has(routeKey(floor.map.width, floor.map.height, p)) ? undefined : p
    })
  }
  for (const passenger of crew) {
    const place = door ?? evacuation?.places.shift()
    let exit = place?.cell ?? findExit(w, position(e), passenger.type, spec(w, e))
    // The wreck will leave the map before movement resumes. Its cell
    // can be the only dry exit, e.g. on a one-tile island.
    if (!exit && e.parts.health.hp <= 0 && !building(spec(w, e))) {
      const at = position(e),
        movement = w.rules.units[passenger.type]!.movement
      if (
        terrainSpeed(surface(w), movement, at) &&
        !occupiedCells(w, e.id, movement === 'air').has(
          routeKey(w.rules.map.width, w.rules.map.height, at),
        )
      )
        exit = at
    }
    if (!exit) {
      if (keepBlocked) remaining.push(passenger)
      continue
    }
    const soldier = emitUnit(w, passenger.owner, passenger.type, exit)
    if (door) {
      const s = service(soldier)
      s.facing = facing(position(e), exit)
      if (s.hull !== undefined) s.hull = s.facing * 32
      if (door.clear && !s.mission && !passenger.resume)
        soldier.parts.order = { kind: 'move', destination: door.clear }
    }
    if (place && place.slot && (door || evacuation)) {
      const s = service(soldier),
        mouth = evacuation?.mouth ?? position(e),
        start = door ? 64 : 256
      s.facing = facing(mouth, exit)
      s.subcell = place.slot
      s.walk = {
        x: (mouth.x - exit.x) * start,
        y: (mouth.y - exit.y) * start,
        slot: place.slot,
        shift: true,
        wait: false,
      }
    }
    if (passenger.charge) {
      const { bomb, boarded } = passenger.charge
      service(soldier).bomb = { ...bomb, due: bomb.due + w.tick - boarded }
    }
    if (e.parts.health.hp <= 0 && !building(spec(w, e))) service(soldier).origin = 'survivor'
    soldier.parts.health.hp = passenger.hp
    copyExperience(service(soldier), passenger)
    if (service(e).bunker) {
      soldier.parts.weapon = { ...e.parts.weapon, fireAt: null }
      service(soldier).burst = service(e).burst
      const driver = service(soldier),
        host = service(e)
      driver.facing = host.facing
      if (host.turret) driver.turret = { ...host.turret }
      if (host.lastTurretShot !== undefined) driver.lastTurretShot = host.lastTurretShot
    }
    if (passenger.gun) {
      soldier.parts.weapon.readyAt = passenger.gun.readyAt
      soldier.parts.weapon.heat = passenger.gun.heat
      const captive = passenger.gun.captive ? w.get(passenger.gun.captive) : undefined
      if (captive && captive.parts.control.controller === e.id) {
        e.parts.control.links = e.parts.control.links.filter((id) => id !== captive.id)
        soldier.parts.control.links.push(captive.id)
        captive.parts.control.controller = soldier.id
        captive.owner = soldier.owner
      }
    }
    if (passenger.disguise) service(soldier).disguise = passenger.disguise
    if (passenger.resume && keepBlocked)
      service(soldier).plan = { active: null, remaining: [passenger.resume], started: w.tick }
  }
  service(e).passengers = door ? aboard.slice(1) : remaining
  if (!remaining.length && post) emptyPost(w, e)
  if (!remaining.length && service(e).bunker) {
    delete service(e).bunker
    delete service(e).turret
    delete service(e).lastTurretShot
    delete service(e).hull
    service(e).burst = 0
    e.parts.weapon = { readyAt: w.tick, fireAt: null, heat: 0 }
  }
  if (!remaining.length && tagged(w.rules, e.type, 'garrison')) {
    // Authored control points return intact when the last occupant leaves,
    // including a forced evacuation caused by a lethal hit.
    if (tagged(w.rules, e.type, 'reusable-garrison')) e.parts.health.hp = w.rules.units[e.type]!.hp
    e.owner = 0
    e.parts.control.originalOwner = 0
    e.parts.order = { kind: 'idle' }
    e.parts.weapon.fireAt = null
  }
}
export function arrived(w: GameWorld, e: ReadActor, target: ReadActor) {
  return inReach(w, e, position(e), target)
}
export function inReach(w: GameWorld, e: ReadActor, at: Point, target: ReadActor) {
  const edge = nearActor(w, at, target)
  if (distanceSquared(at, edge) > 2 * CELL * CELL) return false
  if (!w.rules.map.levels || w.rules.units[e.type]!.movement === 'air') return true
  const floor = surface(w)
  return Math.abs(level(floor, at) - level(floor, edge)) <= 1
}

export function repairCost(
  price: number,
  hp: number,
  missing: number,
  gain: number,
  percent: number,
  nativeStep?: number,
) {
  if (missing <= 0 || gain <= 0) return 0
  if (nativeStep) {
    // 0x7120D0 uses two integer divisions. The last partial heal is
    // charged at full price, then 0x4508C6 clamps the restored HP.
    const steps = Math.max(1, Math.floor(hp / nativeStep))
    return Math.max(1, percentFloor(Math.floor(price / steps), percent))
  }
  // Custom rules without native timing distribute the fee over damage.
  const due = (amount: number) => Math.ceil((amount * price * percent) / (100 * hp))
  return due(missing) - due(Math.max(0, missing - gain))
}

export function buildingRepair(rules: ReadRules, type: string, hp: number) {
  const unit = rules.units[type]!,
    policy = rules.strategy!
  const missing = unit.hp - hp
  const healed = Math.min(missing, policy.repairStep)
  const free = policy.timing && policy.products[type]!.bonus
  const amount = Math.max(0, unit.cost - (free ? rules.units[free]!.cost : 0))
  return {
    healed,
    cost: repairCost(
      amount,
      unit.hp,
      missing,
      healed,
      policy.repairRate,
      policy.timing ? policy.repairStep : undefined,
    ),
  }
}
// The original decrements the newly armed timer on the same tick.
// Preserve the configured ProduceCashDelay in rules and in the editor.
export const incomeInterval = (rules: ReadRules, delay: number) =>
  Math.max(1, delay - Number(!!rules.strategy?.timing))

export function occupationBenefits(w: GameWorld, e: Actor, owner: number, first: boolean) {
  const d = spec(w, e),
    s = service(e),
    h = house(w, owner)
  if (first && d.initial) {
    h.credits += d.initial
    h.passiveIncome += d.initial
  }
  s.paidAt = w.tick + incomeInterval(w.rules, d.incomeDelay)
  if (!d.grants.length) return
  s.grant = ''
  const known = new Set<string>(h.spyTech)
  for (const u of w.entities())
    if (u.owner === owner) {
      known.add(u.type)
      known.add('grant-' + u.type)
      if (service(u).grant) known.add(service(u).grant)
      for (const tag of spec(w, u).provides) known.add(tag)
    }
  const options = [...new Set(d.grants)].filter((tag) => {
    const product = w.rules.strategy!.products[tag.slice(6)]
    return (
      !known.has(tag) &&
      (!product ||
        (!product.countries.includes(h.country) &&
          !(
            product.countries.length === 0 &&
            product.requires.length > 0 &&
            product.requires.every((group) => group.some((tag) => known.has(tag)))
          ) &&
          !product.bypass.some((token) => known.has(token))))
    )
  })
  if (options.length) s.grant = options[w.random.below('science:secret', options.length)]!
}
// A limboed attacker keeps its own health, promotions and running reload.
// A normal kill vacates the host cell. When a squid unhooks first, the
// ship is still there. 0x62A4A0 selects one of its two perpendiculars.
export function restoreParasite(
  w: GameWorld,
  e: Actor,
  attached: NonNullable<Service['infected']>,
  alongside = false,
) {
  if (house(w, attached.owner).eliminated) return
  const squid = w.rules.strategy!.products[attached.type]!.group === 'naval'
  if (!squid && w.tick < (attached.suppressedUntil ?? 0)) return
  const at = position(e)
  const facing = service(e).facing
  const side = facing <= 2 ? facing + 2 : facing - 2
  const preferred = alongside
    ? { x: at.x + [0, 1, 1, 1, 0, -1, -1, -1][side]!, y: at.y + [-1, -1, 0, 1, 1, 1, 0, -1][side]! }
    : at
  const ignore = alongside ? 0 : e.id
  const movement = w.rules.units[attached.type]!.movement
  const exit =
    terrainSpeed(surface(w), movement, preferred) && !occupiedCells(w, ignore).has(pointKey(w, preferred))
      ? preferred
      : findExit(w, at, attached.type, undefined, 6, ignore)
  if (!exit) return
  const unit = emitUnit(w, attached.owner, attached.type, exit)
  unit.parts.health.hp = attached.hp ?? unit.parts.health.hp
  copyExperience(service(unit), { ...attached, xp: attached.xp ?? 0 })
  if (alongside) {
    service(unit).facing = side
    if (w.rules.strategy!.products[unit.type]!.turnRate) service(unit).hull = side * 32
  }
  unit.parts.weapon.readyAt = Math.max(w.tick, attached.readyAt ?? 0)
  return unit
}
// A parasite is stored in its host until the host disappears from this cell.
export function shedParasite(w: GameWorld, e: Actor) {
  const s = service(e),
    attached = s.infected
  if (!attached || w.rules.strategy!.products[attached.type]!.group === 'naval') return
  s.infected = null
  restoreParasite(w, e, attached)
}
// Path partitions key on the immutable rules instance. Derive a fresh map
// only when a span changes, never mutate the shared rules or serialize caches.
const surfaces = new WeakMap<object, ReadRules>()
export function invalidateSurface(w: GameWorld) {
  gapsByDeck.delete(w.globals.economy!.bridgeDamage)
  surfaces.delete(w.globals.economy!.bridgeDamage)
}
export function surface(w: GameWorld): ReadRules {
  const { rules } = w,
    base = rules.map.match?.underDeck,
    damage = w.globals.economy?.bridgeDamage
  if (!base || !damage) return rules
  const cached = surfaces.get(damage)
  if (cached) return cached
  const gaps = brokenDeck(w).filter((k) => base[k])
  let result = rules
  if (gaps.length) {
    const tiles = rules.map.tiles.slice(),
      levels = rules.map.levels?.slice(),
      width = rules.map.width
    for (const k of gaps) {
      const y = Math.floor(k / width),
        x = k % width,
        value = base[k]!
      const replace = (row: string, c: string) => row.slice(0, x) + c + row.slice(x + 1)
      tiles[y] = replace(tiles[y]!, value[0]!)
      if (levels) levels[y] = replace(levels[y]!, value[1]!)
    }
    // Each changed deck gets its own immutable map. The connectivity and
    // path caches can reuse it until collapse or repair invalidates it.
    const map = Object.freeze({
      ...rules.map,
      tiles: Object.freeze(tiles),
      ...(levels ? { levels: Object.freeze(levels) } : {}),
    })
    result = Object.freeze({ ...rules, map })
  }
  surfaces.set(damage, result)
  return result
}
