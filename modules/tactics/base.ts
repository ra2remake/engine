import { DepositSearch } from './deposits.js'
import { building, footprint, siteClear, withinBase, ring } from './foundation.js'
export { footprint, ring, building } from './foundation.js'
import { allied, position, spawnUnit, terrainSpeed, CELL, distanceSquared } from './model.js'
import type { GameWorld, Actor, ReadActor, ReadRules, Point } from './model.js'
import type { Product, House, Lane, Economy, Passenger } from './strategy.js'
import type { DeepReadonly } from '../../packages/contracts/data.js'
import { cellKey, connectedTo } from './path.js'
export type Blueprint = DeepReadonly<Product>
export const tagged = (rules: ReadRules, type: string, tag: string) =>
  rules.units[type]!.tags.includes(tag)
export const spec = (w: GameWorld, e: ReadActor) => w.rules.strategy!.products[e.type]!
export const service = (e: Actor) => e.parts.service!
export const house = (w: GameWorld, id: number) => w.globals.economy!.houses[id]!
export const pointKey = (w: GameWorld, p: Point) => cellKey(w.rules.map.width, p)
export const level = (rules: ReadRules, p: Point) =>
  parseInt(
    (p.under
      ? rules.map.match?.underDeck?.[p.y * rules.map.width + p.x]?.[1]
      : rules.map.levels?.[p.y]?.[p.x]) ?? '0',
    32,
  )
export const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(n, b))
export function nearest(origin: Point, anchor: Point, d: Pick<Product, 'width' | 'height'>) {
  return {
    x: clamp(origin.x, anchor.x, anchor.x + d.width - 1),
    y: clamp(origin.y, anchor.y, anchor.y + d.height - 1),
  }
}
export function nearActor(w: GameWorld, at: Point, actor: ReadActor) {
  return nearest(at, position(actor), spec(w, actor))
}
export function center(rules: ReadRules, e: ReadActor): Point {
  const d = rules.strategy?.products[e.type],
    p = position(e)
  return d ? { x: p.x + Math.floor(d.width / 2), y: p.y + Math.floor(d.height / 2) } : p
}
const obstacleKeys = new WeakMap<ReadRules, ReadonlySet<number>>()
export function brokenDeck(w: GameWorld) {
  const strength = w.rules.strategy!.bridgeStrength,
    damage = w.globals.economy!.bridgeDamage
  return Object.keys(damage)
    .map(Number)
    .filter((k) => damage[k]! >= strength)
}
export function intactObstacle(w: GameWorld, k: number) {
  const type = w.rules.map.match!.obstacles[k]
  const harm = w.globals.economy!.wallDamage[k]
  return !!type && (!harm || harm < w.rules.units[type]!.hp)
}
export function collapsed(w: GameWorld, gaps = brokenDeck(w)) {
  // Copy the immutable terrain mask once per query. In dense forests this
  // avoids an individual type / health lookup for every undamaged tree.
  let fixed = obstacleKeys.get(w.rules)
  if (!fixed) {
    fixed = new Set(Object.keys(w.rules.map.match!.obstacles).map(Number))
    obstacleKeys.set(w.rules, fixed)
  }
  const cells = new Set(fixed)
  for (const key of Object.keys(w.globals.economy!.wallDamage)) {
    const k = Number(key)
    if (!intactObstacle(w, k)) cells.delete(k)
  }
  for (const k of gaps) if (!w.rules.map.match?.underDeck?.[k]) cells.add(k)
  return cells
}
// A deployed aircraft reserves its ground cell as well as the air slot
// it will need for takeoff. A parked fighter on a pad does not block ground.
export function landedEmplacement(rules: ReadRules, e: ReadActor) {
  return !!e.parts.service?.deployed && tagged(rules, e.type, 'deploy-to-land')
}
export function occupiedCells(w: GameWorld, ignore = 0, air = false) {
  const set = air ? new Set<number>() : collapsed(w)
  for (const e of w.entities()) {
    if (e.id === ignore || e.parts.missile || e.parts.service?.lift) continue
    const d = w.rules.strategy?.products[e.type]
    if ((w.rules.units[e.type]!.movement === 'air') !== air && (air || !landedEmplacement(w.rules, e)))
      continue
    if (!d || d.width * d.height === 1) set.add(pointKey(w, position(e)))
    else for (const p of footprint(position(e), d)) set.add(pointKey(w, p))
  }
  return set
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
  const miner = tagged(w.rules, type, 'miner') && !tagged(w.rules, type, 'worker')
  const nearby = miner ? (search ?? DepositSearch.forPhase(w)).nearest(at, cells, 64) : []
  const access = nearby.length ? connectedTo(surface(w), movement, nearby, cells) : null
  let fallback: Point | null = null
  for (let r = 1; r <= max; r++) {
    const points = [...ring(at, box.width, box.height, r)].sort(
      (a, b) =>
        distanceSquared(a, { x: at.x + Math.floor(box.width / 2), y: at.y + box.height }) -
        distanceSquared(b, { x: at.x + Math.floor(box.width / 2), y: at.y + box.height }),
    )
    for (const p of points) {
      if (!terrainSpeed(surface(w), movement, p) || cells.has(pointKey(w, p))) continue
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
  counts: Map<string, number>
  factories: Map<Lane, ReadActor[]>
  pads: number
  aircraft: number
  recovering: boolean
  disabledBuildings?: boolean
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
  const strategy = rules.strategy!
  const independent = new Set<string>()
  let supply = 0,
    demand = 0,
    radar = false,
    pads = 0,
    aircraft = 0,
    disabledBuildings = false,
    recovering = false
  for (const e of entities) {
    if (e.owner !== id || e.parts.missile || e.parts.service?.wing) continue
    const d = strategy.products[e.type]!,
      s = e.parts.service!
    counts.set(e.type, (counts.get(e.type) ?? 0) + 1)
    if (d.group === 'aircraft' && !s.sortie) aircraft++
    if (s.disabledUntil > tick) {
      if (!rules.units[e.type]!.speed) disabledBuildings = true
      continue
    }
    if (d.power < 0) demand -= d.power
    const def = rules.units[e.type]!
    if (d.power > 0) {
      const bonus = d.extraPower && def.tags.includes('bio') ? s.passengers.length * d.extraPower : 0
      supply += Math.ceil(((d.power + bonus) * e.parts.health.hp) / def.hp)
    }
    providers.add(e.type)
    for (const p of d.provides) {
      providers.add(p)
      if (!d.powered) independent.add(p)
    }
    if (s.grant) providers.add(s.grant)
    for (const lane of d.producers) {
      const list = factories.get(lane) ?? []
      if (h.primary?.[lane] === e.id) list.unshift(e)
      else list.push(e)
      factories.set(lane, list)
      if (lane === 'aircraft') pads += d.pads?.length ?? Math.min(d.width * d.height, d.occupants || 4)
    }
    if (!radar && def.tags.includes('radar')) radar = true
    if (!recovering && (def.tags.includes('mcv') || def.tags.includes('yard'))) recovering = true
  }
  const low = h.blackout > tick || demand > supply
  if (low) {
    for (const p of ['discount', 'purifier', 'satellite']) if (!independent.has(p)) providers.delete(p)
  }
  return {
    supply: h.blackout > tick ? 0 : supply,
    demand,
    low,
    radar: !!rules.map.match?.alwaysRadar || (radar && !low),
    providers,
    counts,
    factories,
    pads,
    aircraft,
    recovering,
    disabledBuildings,
  }
}
export const gridFor = (w: GameWorld, id: number) =>
  network(w.rules, w.entities(), house(w, id), id, w.tick)
// Compute all owners at a phase boundary in entity order. Membership can
// change during production, capture, combat or deployment, so a later
// phase takes its own fresh reading.
export function powerGrids(w: GameWorld) {
  const groups = new Map(w.state.players.map((id) => [id, [] as Actor[]]))
  for (const e of w.entities()) if (e.owner) groups.get(e.owner)!.push(e)
  const grids = new Map<number, Network>()
  for (const [id, actors] of groups) grids.set(id, network(w.rules, actors, house(w, id), id, w.tick))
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
export function price(rules: ReadRules, grid: Network, type: string) {
  const cost = rules.units[type]!.cost,
    d = rules.strategy!.products[type]!
  return (d.group === 'vehicle' || d.group === 'naval') && grid.providers.has('discount')
    ? Math.floor((cost * rules.strategy!.industrialCost) / 100)
    : cost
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
  for (const player of w.state.players)
    economy.houses[player] = {
      credits: options.credits,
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
export function emitUnit(w: GameWorld, owner: number, type: string, p: Point) {
  const e = spawnUnit(w, { ...p, owner, type })
  if (tagged(w.rules, type, 'miner') && !tagged(w.rules, type, 'worker')) startMining(e)
  w.emit('unit:spawned', { entity: e.id, unit: type, owner, ...p })
  return e
}
export function disembark(w: GameWorld, e: Actor, keepBlocked = true) {
  const remaining: Passenger[] = []
  for (const passenger of service(e).passengers) {
    let exit = findExit(w, position(e), passenger.type, spec(w, e))
    // The wreck will leave the map before movement resumes. Its cell
    // can be the only dry exit, e.g. on a one-tile island.
    if (!exit && e.parts.health.hp <= 0 && !building(spec(w, e))) {
      const at = position(e),
        movement = w.rules.units[passenger.type]!.movement
      if (
        terrainSpeed(surface(w), movement, at) &&
        !occupiedCells(w, e.id, movement === 'air').has(pointKey(w, at))
      )
        exit = at
    }
    if (!exit) {
      if (keepBlocked) remaining.push(passenger)
      continue
    }
    const soldier = emitUnit(w, passenger.owner, passenger.type, exit)
    if (passenger.charge) {
      const { bomb, boarded } = passenger.charge
      service(soldier).bomb = { ...bomb, due: bomb.due + w.tick - boarded }
    }
    if (e.parts.health.hp <= 0 && !building(spec(w, e))) service(soldier).origin = 'survivor'
    soldier.parts.health.hp = passenger.hp
    service(soldier).xp = passenger.xp
    if (passenger.disguise) service(soldier).disguise = passenger.disguise
    if (passenger.resume && keepBlocked)
      service(soldier).plan = { active: null, remaining: [passenger.resume], started: w.tick }
  }
  service(e).passengers = remaining
  if (!remaining.length && tagged(w.rules, e.type, 'garrison')) {
    e.owner = 0
    e.parts.control.originalOwner = 0
    e.parts.order = { kind: 'idle' }
    e.parts.weapon.fireAt = null
  }
}
export function arrived(w: GameWorld, e: ReadActor, target: ReadActor) {
  return distanceSquared(position(e), nearActor(w, position(e), target)) <= 2 * CELL * CELL
}

// Charge against the remaining damage. Rounding the price of every step up
// separately makes small, frequent repairs cost more than the configured rate.
export function repairCost(price: number, hp: number, missing: number, gain: number, percent: number) {
  const due = (amount: number) => Math.ceil((amount * price * percent) / (100 * hp))
  return due(missing) - due(Math.max(0, missing - gain))
}

export function buildingRepair(rules: ReadRules, type: string, hp: number) {
  const unit = rules.units[type]!,
    policy = rules.strategy!
  const missing = unit.hp - hp
  const healed = Math.min(missing, policy.repairStep)
  return { healed, cost: repairCost(unit.cost, unit.hp, missing, healed, policy.repairRate) }
}
export function occupationBenefits(w: GameWorld, e: Actor, owner: number, first: boolean) {
  const d = spec(w, e),
    s = service(e),
    h = house(w, owner)
  if (first && d.initial) {
    h.credits += d.initial
    h.passiveIncome += d.initial
  }
  s.paidAt = w.tick + d.incomeDelay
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
// A parasite is stored in its host until the host disappears from this cell.
export function shedParasite(w: GameWorld, e: Actor) {
  const s = service(e),
    attached = s.infected
  if (!attached || w.rules.strategy!.products[attached.type]!.group === 'naval') return
  s.infected = null
  if (
    !attached.damaged &&
    !house(w, attached.owner).eliminated &&
    terrainSpeed(surface(w), w.rules.units[attached.type]!.movement, position(e))
  )
    emitUnit(w, attached.owner, attached.type, { ...position(e) })
}
// Path partitions key on the immutable rules instance. Derive a fresh map
// only when a span changes, never mutate the shared rules or serialize caches.
const surfaces = new WeakMap<object, ReadRules>()
export function invalidateSurface(w: GameWorld) {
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
