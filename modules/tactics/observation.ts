import { careProvider, lanes } from './strategy.js'
import type { PlanStep } from './plan.js'
import { liftMotion } from './displacement.js'
import { missilePosition } from './trajectory.js'
import { submerged, disguise, concealed } from './disguise.js'
import { unitLane } from './foundation.js'
import { allied } from './model.js'
import type { House, Field, Mission, BuildJob } from './strategy.js'
import { Vicinity } from './spatial.js'
import type { Network } from './base.js'
import { exploredCell, SightMask, sightSources } from './visibility.js'
import { catalogue } from './catalogue.js'
import { landedEmplacement, center, network, tagged, buildingRepair } from './base.js'
import { rank, detection } from './targeting.js'
import type { DeepReadonly } from '../../packages/contracts/data.js'
import { check, freeze } from '../../packages/contracts/data.js'
import type { FrameResult, Outcome } from '../../packages/contracts/protocol.js'
import type { WorldState } from '../../packages/simulation/world.js'
import type { Projection } from '../../packages/output/index.js'
import { CELL, distanceSquared, position, stage, terrainSpeed } from './model.js'
import { levelAt } from './radiation.js'
import type { Order, Point, Rules, Tactics, ReadActor } from './model.js'
import { cellKey, stepCost } from './path.js'

export interface Row extends Point {
  neutral?: string
  id: number
  owner: number
  type: string
  hp: number
  maxHp: number
  combat?: {
    /** View ticks. The first image of simulation tick T is displayed at T + 1. */
    missile?: { weapon: string; progress: number; dx: number; dy: number }
    packingUntil?: number
    construction?: { start: number; end: number }
    camouflaged?: true
    surfaced?: true
    diving?: true
    bomb?: true
    landing?: number
    inbound?: { heading: number; start: number }
    care?: 'hospital' | 'workshop'
    healedAt?: number
    repairing?: true
    recharge?: { charge: number; paused: boolean }
    gate?: { start: number; end: number; air: boolean }
    takeoff?: { start: number; climb: number; end: number }
    hull?: number
    parked: boolean
    facing: number
    rank: number
    passengers: number
    exposedVehicle?: string
    deployed: boolean
    warming?: boolean
    releaseAt?: number
    burstIndex?: number
    shield: boolean
    forceShield?: boolean
    // Status visuals describe the visible victim only. The source, expiry
    // tick, parasite owner and control chain are private simulation state.
    attached?: 'grapple' | 'infestation'
    erasing?: boolean
    lifted?: boolean
    tractor?: { target: number; weapon: string }
    phasing?: boolean
    draining?: boolean
    berserk?: boolean
    controlled?: boolean
    rest?: Point
    moving: Point | null
    disabled: boolean
    working: boolean
    travel: number
    subcell: number
  }
  own?: {
    order: Order
    stage: number
    heat: number
    readyAt: number
    fireAt: number | null
    controllers: number
    status?: {
      replaces?: number
      primary?: true
      disguise?: { owner: number; type: string }
      plan?: PlanStep[]
      mission: Mission | null
      pathBlocked?: true
      repairing: boolean
      awaitingFunds?: true
      bonusPending?: boolean
      repairSuppressed?: true
      bomb?: boolean
      controlled?: boolean
      used?: number
      origin?: 'survivor' | 'airdrop'
      aircraftReady?: number
      aircraftXP?: number[]
      firstPassenger?: string
      crew?: { type: string; xp: number }[]
      rally: Point | null
      cargo: number
      value: number
      ammo: number
      charge: number
      grant: string
      disabledUntil: number
      xp: number
    }
  }
}
export interface EconomyView extends House {
  supply: number
  demand: number
  low: boolean
  radar: boolean
  aircraft: number
  pads: number
  scenery?: Point[]
  crates: Point[]
  hazards: { at: Point; until: number; range: number; intensity?: number }[]
  breached: number[]
  bridgeDamage: Record<number, number>
  satellite: boolean
  temporary?: number[]
  beams?: { a: Point; b: Point }[]
  blind: number[]
  prices: Record<string, number>
  fundsPerPeriod: number
  available: string[]
  locked: Record<string, string>
  fields: Field[]
  outages?: { owner: number; until: number }[]
  attacks?: { site: number; source: number }[]
  incoming?: (Point & { at: number; range: number })[]
  eliminatedPlayers: number[]
}
export interface Info {
  economy?: EconomyView
  player: number
  scores: Record<number, number>
  visible: number[]
  outcome: Outcome | null
}
export interface WitnessedUnit {
  id: number
  unit: string
  owner: number
  facing: number
  subcell: number
  offset?: { to: Point; travel: number }
  crash?: Point & { duration: number }
  airborne: boolean
  deployed?: true
}
export type Signal =
  | {
      type:
        | 'weapon:fired'
        | 'weapon:impact'
        | 'unit:destroyed'
        | 'unit:damaged'
        | 'control:acquired'
        | 'control:released'
      subject?: WitnessedUnit
      weapon?: string
      air?: boolean
      x: number
      y: number
    }
  | { type: 'command:result'; sequence: number; rejected: string | null }
  | { type: 'objective:scored'; player: number; score: number }
  | { type: 'game:ended'; winner: number | null }
  | {
      type: 'battle:notice'
      kind: string
      factory?: string
      owner: number
      unit: string
      trail?: Point
      heading?: number
      amount: number
      x: number
      y: number
    }
  | {
      type: 'battle:trace'
      actor?: number
      fragmentOwner?: number
      planes?: number
      target?: number
      origin?: WitnessedUnit
      destination?: WitnessedUnit
      x: number
      y: number
      aimX: number
      aimY: number
      due: number
      weapon: string
    }

type State = DeepReadonly<WorldState<Tactics>>
// All satellites see the same underlying mineral field. Keep at most
// one detached survey and verify its ordered scalar values on each read.
// Jamming is applied independently below, before any fields are published.
function surveys() {
  let last: Field[] | undefined
  return (deposits: DeepReadonly<Record<number, Field>>) => {
    const fields = Object.values(deposits)
    const same = (field: Readonly<Field>, i: number) => {
      const old = last?.[i]
      return (
        old &&
        old.x === field.x &&
        old.y === field.y &&
        old.amount === field.amount &&
        old.kind === field.kind
      )
    }
    if (last && last.length === fields.length && fields.every(same)) return last
    const next = fields.map((field, i) => (same(field, i) ? last![i]! : Object.freeze({ ...field })))
    Object.freeze(next)
    last = next
    return next
  }
}
// Only data independent of observer identity may be shared here. The
// adapter projects a single committed frame for several seats. The next
// commit has a different immutable result even after a rewind. Never
// retain a world entity (the simulation lends those only for this call).
interface Publication {
  frame: FrameResult
  survey?: Field[]
  publicRows: (Row | undefined)[]
  groups: Map<number, boolean>
  facts: ReturnType<typeof frameFacts>
}

// Index only observer-independent facts, once per committed frame. Store
// indices and scalar values, never a borrowed world entity or hidden row.
function frameFacts(rules: Rules, s: State, shared = false) {
  // Only the absence of any concealment is observer independent.
  // Never cache whether an observer can see or identify a hidden unit.
  const ordinary =
    shared && s.players.length > 2 && s.players.some((id) => !allied(rules, id, s.players[0]!))
      ? new Uint8Array(s.entities.length)
      : undefined
  const repairingDocks = new Set<number>()
  const submerged: number[] = [],
    jammers: number[] = [],
    income: number[] = []
  const linked = new Set<number>()
  const links: { shooter: number; target: number; weapon: string; structural?: true }[] = []
  const products = rules.strategy?.products
  for (let i = 0; i < s.entities.length; i++) {
    const e = s.entities[i]!,
      status = e.parts.service
    if (!status) continue
    const mission = status.mission
    if (mission?.kind === 'service') repairingDocks.add(mission.target)
    if (products) {
      const d = products[e.type]!
      if (ordinary && !disguise(rules, e, s.nextTick) && !concealed(rules, e, s.nextTick)) ordinary[i] = 1
      if (e.owner && d.income)
        income[e.owner] = (income[e.owner] ?? 0) + Math.floor((d.income * 100) / d.incomeDelay)
      if (e.owner && d.gapRadius && status.disabledUntil <= s.nextTick) jammers.push(i)
      if (rules.units[e.type]!.tags.includes('dive')) submerged.push(i)
    }
    if (
      status.structuralBeam &&
      e.parts.order.kind === 'attack' &&
      status.lastTarget === e.parts.order.target
    ) {
      links.push({
        shooter: e.id,
        target: status.lastTarget,
        weapon: status.structuralBeam,
        structural: true,
      })
      linked.add(e.id)
    }
    if (status.lift) {
      links.push({ shooter: status.lift.source, target: e.id, weapon: status.lift.weapon })
      linked.add(status.lift.source)
    }
  }
  const sources = shared ? sightSources(rules, s.players, s.entities) : undefined
  return { repairingDocks, submerged, jammers, income, links, linked, ordinary, sources }
}
// World snapshots are strictly ordered by id, and filtering preserves that
// order. Sparse shots and beams need no extra full roster index per seat.
function byId<T extends { readonly id: number }>(rows: readonly T[], id: number): T | undefined {
  let lo = 0,
    hi = rows.length - 1
  while (lo <= hi) {
    const i = (lo + hi) >>> 1,
      entry = rows[i]!
    if (entry.id === id) return entry
    if (entry.id < id) lo = i + 1
    else hi = i - 1
  }
  return undefined
}
const idle: Order = Object.freeze({ kind: 'idle' })
// Enumerate only references when sealing thousands of flat records. A
// new non-scalar property must be covered before this file will compile.
// All deeper structures still use the general recursive contract.
type Children<T> = {
  [K in keyof T as Extract<T[K], object> extends never ? never : K]-?: true
}
type Own = NonNullable<Row['own']>
type Combat = NonNullable<Row['combat']>
type Detail = NonNullable<Own['status']>
type Covered<T, K extends keyof Children<T>> = Exclude<keyof Children<T>, K> extends never ? T : never
// Jobs and missions are copied by value. No serialization or world
// references on this hot path, even for mass advance orders.
function ordersOf(queues: DeepReadonly<House['queues']>) {
  const result = {} as House['queues']
  for (const lane of lanes)
    result[lane] = queues[lane].map((job): Covered<BuildJob, never> => ({ ...job }))
  return result
}
function missionOf(mission: DeepReadonly<Mission>): Mission {
  switch (mission.kind) {
    case 'exit':
      return {
        ...mission,
        target: { ...mission.target },
        rally: mission.rally ? { ...mission.rally } : null,
      }
    case 'advance':
      return { ...mission, target: { ...mission.target } }
    case 'gather':
      return { ...mission, target: mission.target ? { ...mission.target } : null }
    case 'escort':
    case 'enter':
    case 'service':
    case 'rearm':
      return { kind: mission.kind, target: mission.target }
  }
}
function sealRow(row: Row) {
  // These two records have specialized children. The remaining topology
  // is checked here too, so a future sibling cannot bypass deep freezing.
  const { combat, own } = row
  if (combat) {
    // Named accesses keep the common mobile record on one fast path.
    // Point values are flat. Other capabilities can have nested effects.
    if (combat.moving) Object.freeze<Covered<Point, never>>(combat.moving)
    if (combat.rest) Object.freeze<Covered<Point, never>>(combat.rest)
    if (combat.construction) freeze(combat.construction)
    if (combat.missile) freeze(combat.missile)
    if (combat.inbound) freeze(combat.inbound)
    if (combat.recharge) freeze(combat.recharge)
    if (combat.gate) freeze(combat.gate)
    if (combat.takeoff) freeze(combat.takeoff)
    if (combat.tractor) freeze(combat.tractor)
    Object.freeze<
      Covered<
        Combat,
        | 'moving'
        | 'rest'
        | 'construction'
        | 'inbound'
        | 'recharge'
        | 'gate'
        | 'takeoff'
        | 'tractor'
        | 'missile'
      >
    >(combat)
  }
  if (own) {
    if (own.order !== idle) freeze(own.order)
    const detail = own.status
    if (detail) {
      if (detail.disguise) freeze(detail.disguise)
      if (detail.plan) freeze(detail.plan)
      if (detail.mission) freeze(detail.mission)
      if (detail.crew) freeze(detail.crew)
      if (detail.aircraftXP) freeze(detail.aircraftXP)
      if (detail.rally) freeze(detail.rally)
      Object.freeze<Covered<Detail, 'disguise' | 'plan' | 'mission' | 'crew' | 'rally' | 'aircraftXP'>>(
        detail,
      )
    }
    Object.freeze<Covered<Own, 'order' | 'status'>>(own)
  }
  Object.freeze<Covered<Row, 'combat' | 'own'>>(row)
}
function context(rules: Rules, shared = false) {
  return {
    catalogue: catalogue(rules),
    masks: new Map<number, SightMask>(),
    survey: shared ? surveys() : undefined,
    publication: undefined as Publication | undefined,
  }
}

// A projector belongs to a single match. Old published data are never
// used as scratch space, even on a late grant or seat change.
export function createObserver(rules: Rules) {
  const seats = context(rules, true)
  let audience: ReturnType<typeof context> | undefined
  return (s: State, player: number, frame?: FrameResult, overview = false) => {
    const cache = overview ? (audience ??= context(rules, true)) : seats
    if (frame && Object.isFrozen(frame) && frame.nextTick === s.nextTick && s.players.length > 1) {
      if (cache.publication?.frame !== frame) {
        cache.publication = {
          frame,
          publicRows: [],
          groups: new Map(),
          facts: frameFacts(rules, s, true),
        }
      }
    } else cache.publication = undefined
    const result = project(rules, s, player, cache, frame, overview)
    // All public and private records are now complete and sealed.
    Object.freeze(result.view.rows)
    // This numeric array has no children, and may be reused for an ally.
    Object.freeze(result.view.info.visible)
    const { economy } = result.view.info
    if (economy) {
      Object.freeze(economy.available)
      Object.freeze(economy.prices)
      Object.freeze(economy.locked)
    }
    return result
  }
}
export function observe(rules: Rules, s: State, player: number, frame?: FrameResult) {
  return project(rules, s, player, context(rules), frame)
}

// Project by whitelist. No global event IDs, hidden source IDs, AI state,
// controller lists, uncommitted tasks or future shell destinations cross here.
function project(
  rules: Rules,
  s: State,
  player: number,
  cache: ReturnType<typeof context>,
  frame?: FrameResult,
  overview = false,
): Projection<Row, Info, Signal> {
  check(s.players.includes(player), 'UNKNOWN_PLAYER')
  const { width, height } = rules.map
  const scans =
    s.globals.economy?.scans.filter(
      (scan) => allied(rules, player, scan.owner) && scan.until >= s.nextTick,
    ) ?? []
  const group = s.players.find((id) => allied(rules, player, id))!
  let mask = cache.masks.get(group)
  if (!mask) cache.masks.set(group, (mask = new SightMask(rules)))
  const temporary = s.globals.economy?.flashes?.filter(
    (f) => f.until > s.nextTick && allied(rules, player, f.owner),
  )
  const memory = s.globals.economy?.exploration?.[player]
  const rows: Row[] = []
  const own = s.globals.economy?.houses[player]
  // Jammer density must not multiply the cost of building a power grid.
  // These networks contain live actors and are local to this projection.
  const grids = new Map<number, Network>()
  function gridOf(id: number) {
    let result = grids.get(id)
    if (!result) {
      result = network(rules, s.entities, s.globals.economy!.houses[id]!, id, s.nextTick)
      grids.set(id, result)
    }
    return result
  }
  const grid = own ? gridOf(player) : null
  const persistent = rules.map.match?.fogOfWar === false
  const satellite =
      overview ||
      (persistent && !!rules.map.match?.explored && !own?.shroudedAt) ||
      !!grid?.providers.has('satellite') ||
      (own?.revealUntil ?? 0) > s.nextTick,
    blind = new Set<number>()
  const publication = cache.publication
  // Direct allied sight and scans use the same circles. A satellite,
  // exploration history and gaps remain independent for every observer.
  const keys = !satellite && !memory,
    prepared = publication?.groups.get(group)
  if (prepared === undefined || (!prepared && keys)) {
    mask.refresh(player, s.entities, scans, keys, publication?.facts.sources?.get(player))
    publication?.groups.set(group, keys)
  }
  const {
    repairingDocks,
    submerged: divers,
    jammers,
    income,
    links,
    linked,
    ordinary: unmasked,
  } = publication?.facts ?? frameFacts(rules, s)
  const fundsPerPeriod = income[player] ?? 0
  if (!overview && (satellite || memory))
    for (const index of jammers) {
      const actor = s.entities[index]!
      if (allied(rules, player, actor.owner) || gridOf(actor.owner).low) continue
      const d = rules.strategy!.products[actor.type]!
      const r = d.gapRadius,
        o = center(rules, actor)
      for (let y = Math.max(0, o.y - r); y <= Math.min(height - 1, o.y + r); y++)
        for (let x = Math.max(0, o.x - r); x <= Math.min(width - 1, o.x + r); x++)
          if (!mask.has(y * width + x) && distanceSquared(o, { x, y }) <= (r * CELL) ** 2)
            blind.add(y * width + x)
    }
  // Firing grants a short-lived view, never exploration. Keep the normal
  // survey cache independent of each shot and publish only the extra cells.
  const ordinary = memory ? mask.history(memory, blind) : mask.visible
  const exposed = new Set<number>()
  const unobstructed = satellite && !blind.size
  const seen = (key: number) =>
    unobstructed ||
    mask.has(key) ||
    exposed.has(key) ||
    ((satellite || exploredCell(memory, key)) && !blind.has(key))
  for (const site of temporary ?? []) {
    for (let y = Math.max(0, site.y - 1); y < Math.min(height, site.y + site.height + 1); y++)
      for (let x = Math.max(0, site.x - 1); x < Math.min(width, site.x + site.width + 1); x++) {
        const key = y * width + x
        if (!seen(key)) {
          exposed.add(key)
          blind.delete(key)
        }
      }
  }
  // Extend only the cell of a sonar contact beyond direct sight. Keep it
  // temporary so losing power never leaves a hole in the shroud.
  let detectors: Vicinity<ReadActor> | undefined
  for (const index of divers) {
    const e = s.entities[index]!
    const k = cellKey(width, position(e))
    if (!seen(k) && detected(e, false)) {
      exposed.add(k)
      blind.delete(k)
    }
  }
  const visible = exposed.size ? [...ordinary, ...exposed].sort((a, b) => a - b) : ordinary
  let economy: EconomyView | undefined
  if (grid && own && rules.strategy) {
    const { available, locked, prices } = cache.catalogue(player, own, grid)
    const deposits = s.globals.economy!.deposits
    let fields: Field[] = []
    // Numeric deposit keys are already in cell order. For a large,
    // ordered survey, visit the sparse deposits instead of every cell.
    // Ordinary line of sight retains the original mask encounter order.
    if (satellite || ((memory || exposed.size) && visible.length > 1024)) {
      const all =
        cache.publication?.survey ??
        cache.survey?.(deposits) ??
        Object.values(deposits).map((f) => ({ ...f }))
      if (cache.publication) cache.publication.survey = all
      fields = !satellite || blind.size ? all.filter((f) => seen(cellKey(width, f))) : all
    } else
      for (const k of memory || exposed.size ? visible : mask.keys)
        if (deposits[k]) fields.push({ ...deposits[k]! })
    const { supply, demand, low, radar, pads, aircraft } = grid
    const breached = Object.entries(s.globals.economy!.wallDamage)
      .filter(
        ([key, harm]) =>
          seen(Number(key)) && harm === rules.units[rules.map.match!.obstacles[Number(key)]!]!.hp,
      )
      .map(([key]) => Number(key))
    const bridgeDamage: Record<number, number> = {}
    for (const [key, harm] of Object.entries(s.globals.economy!.bridgeDamage))
      if (seen(Number(key))) bridgeDamage[Number(key)] = harm
    const crates = Object.values(s.globals.economy!.crates)
      .filter((p) => seen(cellKey(width, p)))
      .map(({ x, y }) => ({ x, y }))
    const hazards = s.globals
      .economy!.hazards.filter((h) => seen(cellKey(width, h.at)))
      .map((h) => ({
        at: { ...h.at },
        until: h.until,
        range: h.range,
        ...(h.radiation
          ? {
              intensity: Math.min(
                100,
                Math.ceil(
                  (100 * levelAt(rules.strategy!, h, s.nextTick)) / rules.strategy!.radiationLimit,
                ),
              ),
            }
          : {}),
      }))
    economy = {
      ...own,
      primary: Object.fromEntries(
        [...grid.factories]
          .filter(([lane]) => lane !== 'structure' && lane !== 'defense')
          .map(([lane, factories]) => [lane, factories[0]!.id]),
      ),
      spyTech: [...own.spyTech],
      queues: ordersOf(own.queues),
      breached,
      crates,
      hazards,
      bridgeDamage,
      satellite,
      blind: [...blind],
      ...(exposed.size ? { temporary: [...exposed] } : {}),
      prices,
      available,
      locked,
      supply,
      demand,
      low,
      radar: overview || radar,
      pads,
      aircraft,
      fundsPerPeriod,
      fields,
      outages: s.players.flatMap((owner) => {
        const until = s.globals.economy!.houses[owner]!.blackout
        return until > s.nextTick ? [{ owner, until }] : []
      }),
      eliminatedPlayers: s.players.filter((id) => s.globals.economy!.houses[id]!.eliminated),
    }
  }
  function detected(e: ReadActor, masked: boolean) {
    detectors ??= new Vicinity(
      rules,
      s.entities.filter((a) => !a.parts.missile && allied(rules, player, a.owner)),
    )
    const at = position(e)
    return detectors.viewers(at).some((a) => {
      const radius = detection(
        rules,
        a,
        e,
        masked,
        !tagged(rules, a.type, 'radar') ||
          !!(a.owner && (a.parts.service?.disabledUntil ?? 0) <= s.nextTick && !gridOf(a.owner).low),
      )
      return (!masked || radius > 0) && distanceSquared(center(rules, a), at) <= (radius * CELL) ** 2
    })
  }
  // Most rows are complete here. Seal them while still hot, keeping
  // only those that may receive a per-seat beam or replacement event.
  const deploying = frame?.events.some((event) => event.type === 'unit:deployed')
  const pending: Row[] = []
  const attacks: { site: number; source: number }[] = []
  function publish(row: Row) {
    if (cache.survey) {
      if ((row.own && deploying) || linked.has(row.id)) pending.push(row)
      else sealRow(row)
    }
    rows.push(row)
  }
  for (let i = 0; i < s.entities.length; i++) {
    // Check sight even for shared rows. Foreign uniforms, hidden enemies
    // and beam sources must pass through this observer's full projection.
    const contact = publication?.publicRows[i]
    if (
      contact &&
      contact.owner !== player &&
      (unmasked?.[i] || allied(rules, player, contact.owner)) &&
      (unobstructed || seen(cellKey(width, contact)))
    ) {
      rows.push(contact)
      continue
    }
    const e = s.entities[i]!,
      d = rules.strategy?.products[e.type],
      status = e.parts.service
    if (
      (!d || e.owner !== player) &&
      !seen(cellKey(width, position(e))) &&
      (!d || d.width * d.height === 1 || !mask.intersects(position(e), d.width, d.height, seen))
    )
      continue
    const hostile = !overview && !!d && !allied(rules, player, e.owner)
    const cover = d && (hostile || d.camouflageDelay) ? disguise(rules, e, s.nextTick) : undefined
    let masked: { owner: number; type: string } | undefined
    if (hostile && cover && cover !== 'tree') {
      masked = cover
    } else if (
      hostile &&
      (cover === 'tree' || concealed(rules, e, s.nextTick)) &&
      !scans.some(({ target, range }) => distanceSquared(position(e), target) <= (range * CELL) ** 2) &&
      !detected(e, !!cover)
    ) {
      if (cover === 'tree' && economy) (economy.scenery ??= []).push({ ...position(e) })
      continue
    }
    // Grants, masks, cloaking, detection and disguise have already been
    // resolved for *this* observer. A regular foreign contact has no owner
    // fields. Beams are excluded since each observer sees different links.
    // In a duel only neutral contacts have two non-owner consumers.
    const shared =
      publication &&
      (!e.owner || s.players.length > 2) &&
      e.owner !== player &&
      !masked &&
      cover !== 'tree' &&
      !linked.has(e.id)
        ? publication.publicRows
        : undefined
    const other = shared?.[i]
    if (other) {
      rows.push(other)
      continue
    }
    const unit = rules.units[e.type]!,
      { weapon, health, order, control } = e.parts
    const cell = position(e)
    const row: Row = {
      id: e.id,
      type: e.type,
      owner: e.owner,
      hp: health.hp,
      maxHp: unit.hp,
      x: cell.x,
      y: cell.y,
    }
    if (cell.under) row.under = true
    if (!e.owner && status?.neutral) row.neutral = status.neutral
    if (
      e.owner === player &&
      !e.parts.missile &&
      !status?.sortie &&
      !status?.wing &&
      !(status?.factory && tagged(rules, e.type, 'worker'))
    )
      row.own = {
        order:
          order.kind === 'idle' && cache.survey
            ? idle
            : 'destination' in order
              ? { ...order, destination: { ...order.destination } }
              : { ...order },
        stage: stage(unit, weapon.heat),
        heat: weapon.heat,
        readyAt: weapon.readyAt,
        fireAt: weapon.fireAt,
        controllers: control.links.length,
      }
    if (status && d) {
      const halt = status.halt
      const moving = halt?.to ?? e.parts.motor.next
      const deck = moving && cellKey(width, moving)
      const base =
        deck != null &&
        rules.strategy &&
        s.globals.economy?.bridgeDamage[deck] === rules.strategy.bridgeStrength
          ? rules.map.match?.underDeck?.[deck]?.[0]
          : undefined
      const travel = moving
        ? Math.min(
            1000,
            Math.floor(
              ((halt?.credit ?? e.parts.motor.credit) * 1000) /
                stepCost(
                  position(e),
                  moving,
                  base
                    ? (rules.terrain[base]![unit.movement] ?? 0)
                    : terrainSpeed(rules, unit.movement, moving),
                ),
            ),
          )
        : 0
      if (masked) {
        row.type = masked.type
        row.owner = masked.owner
        row.maxHp = rules.units[row.type]!.hp
        row.hp =
          health.hp === unit.hp
            ? row.maxHp
            : Math.max(1, Math.min(row.maxHp - 1, Math.ceil((health.hp * row.maxHp) / unit.hp)))
        row.combat = {
          // A copied jump infantry uniform walks on the ground.
          parked: rules.units[row.type]!.movement === 'air',
          travel,
          subcell: status.subcell,
          facing: status.facing,
          rank: 0,
          passengers: 0,
          deployed: false,
          shield: false,
          moving: !halt && moving ? { ...moving } : null,
          ...(halt ? { rest: { ...halt.to } } : {}),
          disabled: false,
          working: false,
        }
        publish(row)
        continue
      }
      // Keep the common mobile record in one shape. Optional capabilities
      // are projected explicitly so a new service field is private by default.
      const { tags } = unit,
        now = s.nextTick
      const combat: NonNullable<Row['combat']> = {
        parked: status.parked || landedEmplacement(rules, e),
        travel,
        subcell: status.subcell,
        facing: status.facing,
        rank: status.xp ? rank(rules, e) : 0,
        passengers: status.passengers.length,
        deployed: status.deployed,
        shield: status.shieldUntil > now,
        moving: !halt && moving ? { ...moving } : null,
        disabled:
          !!status.lift ||
          status.disabledUntil > now ||
          !!(
            e.owner &&
            !row.own &&
            d.powered &&
            d.producers.includes('aircraft') &&
            gridOf(e.owner).low
          ) ||
          !!(
            row.own &&
            ((d.powered && grid?.low) ||
              (tags.includes('robot') && (grid?.low || !grid?.providers.has('robot-control'))))
          ),
        working:
          repairingDocks.has(e.id) ||
          (status.mission?.kind === 'gather' &&
            !!status.mission.target &&
            order.kind === 'idle' &&
            status.workAt > now),
      }
      row.combat = combat
      if (status.hull !== undefined) combat.hull = status.hull
      if (cover === 'tree' && allied(rules, e.owner, player)) combat.camouflaged = true
      if (status.repairing) combat.repairing = true
      if (e.owner && d.special && tags.includes('superweapon')) {
        combat.recharge = {
          charge: status.charge,
          paused:
            (status.buildUntil ?? 0) > now ||
            status.disabledUntil > now ||
            (d.powered && gridOf(e.owner).low),
        }
      }
      if (status.gate)
        combat.gate = { start: status.gate.start + 1, end: status.gate.end + 1, air: status.gate.air }
      if (status.takeoff)
        combat.takeoff = {
          start: status.takeoff.start + 1,
          climb: status.takeoff.climb + 1,
          end: status.takeoff.end + 1,
        }
      if (status.buildUntil !== undefined && d.buildup)
        combat.construction = { start: status.buildUntil + 1 - d.buildup, end: status.buildUntil + 1 }
      if (status.bomb) combat.bomb = true
      if (status.sortie?.approach && status.sortie.approach.start + 45 > now)
        combat.inbound = { ...status.sortie.approach }
      if (status.droppingUntil && status.droppingUntil > now) combat.landing = status.droppingUntil
      const provider =
        e.owner === player && grid && (grid.providers.has('hospital') || grid.providers.has('workshop'))
          ? careProvider(d, tags)
          : undefined
      if (provider && e.owner === player && grid?.providers.has(provider)) {
        combat.care = provider
        if (status.healedAt) combat.healedAt = status.healedAt
      }
      if (e.parts.missile) {
        const { x, y, progress } = missilePosition(rules, e, now - 1)
        combat.missile = { weapon: e.parts.missile.shot.weapon, progress, dx: x - cell.x, dy: y - cell.y }
      }
      if (tags.includes('dive')) {
        if (submerged(e, now)) combat.diving = true
        else combat.surfaced = true
      } else if (tags.includes('submerged') && weapon.readyAt > now) combat.surfaced = true
      if (status.passengers[0] && tags.includes('tankbunker'))
        combat.exposedVehicle = status.passengers[0].type
      if (status.siphon && status.siphon.until > now) combat.draining = true
      if (status.infected)
        combat.attached =
          rules.strategy!.products[status.infected.type]?.group === 'naval' ? 'grapple' : 'infestation'
      if (status.frozenUntil > now && status.erase > 0) combat.erasing = true
      if (status.disabledUntil > now && tags.includes('chronojump')) combat.phasing = true
      if (status.chaosUntil > now) combat.berserk = true
      if (control.controller !== null) combat.controlled = true
      if (weapon.fireAt !== null) {
        combat.warming = true
        combat.releaseAt = weapon.fireAt + 1
      }
      if (status.burst) combat.burstIndex = status.burst
      if (combat.shield && status.forceShield) combat.forceShield = true
      if (halt) combat.rest = { ...halt.to }
      if (status.lift) {
        combat.lifted = true
        Object.assign(combat, liftMotion(e, now))
      }
      if (status.packingUntil !== undefined && status.packingUntil >= now)
        combat.packingUntil = status.packingUntil! + 1
      if (row.own) {
        const { mission } = status
        const detail: NonNullable<typeof row.own.status> = {
          mission: mission ? missionOf(mission) : null,
          rally: status.rally ? { ...status.rally } : null,
          repairing: status.repairing,
          cargo: status.cargo,
          value: status.cargoValue,
          ammo: status.ammo,
          charge: status.charge,
          grant: status.grant,
          disabledUntil: status.disabledUntil,
          xp: status.xp,
        }
        if (status.blocked >= 4) detail.pathBlocked = true
        if (status.origin) detail.origin = status.origin
        if (d.airWing) {
          detail.aircraftReady =
            status.hangar?.filter((b) => !b.plane && b.readyAt <= now).length ?? d.airWing.size
          detail.aircraftXP =
            status.hangar?.map((b) =>
              b.plane ? (byId(s.entities, b.plane)?.parts.service?.xp ?? 0) : b.xp,
            ) ?? Array(d.airWing.size).fill(0)
        }
        if (d.bonus) detail.bonusPending = !status.initialized
        row.own.status = detail
        if (status.attacker && now - status.lastHit <= 6 * rules.tickRate)
          attacks.push({ site: e.id, source: status.attacker })
        const lane = d.producers.length && unitLane(d)
        if (lane && grid?.factories.get(lane)?.[0]?.id === e.id) detail.primary = true
        if (status.disguise) detail.disguise = { ...status.disguise }
        if (status.repairing && own && own.credits < buildingRepair(rules, e.type, health.hp).cost)
          detail.awaitingFunds = true
        if (status.repairSuppressed) detail.repairSuppressed = true
        if (status.bomb) detail.bomb = true
        if (control.controller !== null) detail.controlled = true
        if (status.passengers.length) {
          detail.firstPassenger = status.passengers[0]!.type
          detail.crew = status.passengers.map(({ type, xp }) => ({ type, xp }))
          detail.used = status.passengers.reduce(
            (sum, rider) => sum + rules.strategy!.products[rider.type]!.size,
            0,
          )
        }
        if (status.plan)
          detail.plan = [
            ...(status.plan.active ? [status.plan.active] : []),
            ...status.plan.remaining,
          ].map((step) => ({ type: step.type, args: { ...step.args } }))
      }
    }
    publish(row)
    if (shared) shared[i] = row
  }
  const events: Signal[] = []
  for (const result of frame?.decisions ?? [])
    if (result.playerId === player) {
      events.push({ type: 'command:result', sequence: result.sequence, rejected: result.rejected })
    }
  // An impact may be visible even when the shooter is not. Only attach
  // identities from this seat's rows. A dead unit has already left the
  // table, so use its final state only for ordinary visible casualties.
  function contact(id: unknown) {
    return economy && typeof id === 'number' ? byId(rows, id) : undefined
  }
  // Only disclose attackers still in direct contact and public launch notices.
  if (economy) {
    for (const hit of attacks) {
      const attacker = contact(hit.source)
      if (attacker && !allied(rules, player, attacker.owner)) (economy.attacks ??= []).push(hit)
    }
    for (const strike of s.globals.economy!.strikes) {
      if (!['strike', 'storm', 'control'].includes(strike.ability) || allied(rules, player, strike.owner))
        continue
      const blast = strike.payload ? (rules.weapons[strike.payload]?.radius ?? 0) / CELL : 0
      const incoming = (economy.incoming ??= [])
      incoming.push({ ...strike.target, at: strike.at, range: Math.max(blast, strike.range) })
    }
  }
  // A clipped line has no hidden actor id or endpoint outside this seat's sight.
  for (const { shooter, target, weapon, structural } of links) {
    const from = contact(shooter)
    if (from?.combat && (structural ? contact(target)?.combat : contact(target)?.combat?.lifted))
      from.combat.tractor = { target, weapon }
    else if (economy) {
      const a = byId(s.entities, shooter)?.parts.position,
        victim = byId(s.entities, target),
        b = victim && (structural ? center(rules, victim) : position(victim))
      if (!a || !b) continue
      const n = Math.max(1, Math.abs(b.x - a.x), Math.abs(b.y - a.y))
      let segment: { a: Point; b: Point } | undefined
      for (let i = 0; i <= n; i++) {
        const p = {
          x: Math.round(a.x + ((b.x - a.x) * i) / n),
          y: Math.round(a.y + ((b.y - a.y) * i) / n),
        }
        if (!seen(cellKey(width, p))) {
          segment = undefined
          continue
        }
        if (!segment) {
          segment = { a: p, b: p }
          ;(economy.beams ??= []).push(segment)
        } else segment.b = p
      }
    }
  }
  function witness(row: Row): WitnessedUnit {
    return {
      id: row.id,
      unit: row.type,
      owner: row.owner,
      facing: row.combat!.facing,
      ...(row.combat!.deployed ? { deployed: true as const } : {}),
      subcell: row.combat!.subcell,
      ...(row.combat!.rest ? { offset: { to: row.combat!.rest, travel: row.combat!.travel } } : {}),
      airborne:
        !!row.combat?.landing ||
        !!row.combat?.lifted ||
        (rules.units[row.type]!.movement === 'air' && !row.combat!.parked),
    }
  }
  for (const { type, data, witnesses } of frame?.events ?? []) {
    // A torpedo crossing into observed water gets only a clipped trajectory.
    // No gun, actor, owner or hidden launch location enters the seat stream.
    if (
      type === 'weapon:fired' &&
      economy &&
      typeof data.unit === 'string' &&
      rules.units[data.unit]?.tags.includes('dive') &&
      !contact(data.entity) &&
      typeof data.aimX === 'number' &&
      typeof data.aimY === 'number'
    ) {
      const x = data.aimX,
        y = data.aimY
      if (seen(y * width + x)) {
        const dx = Number(data.x) - x,
          dy = Number(data.y) - y,
          n = Math.max(Math.abs(dx), Math.abs(dy))
        let start = { x, y }
        for (let i = 1; i < n; i++) {
          const at = { x: x + Math.round((dx * i) / n), y: y + Math.round((dy * i) / n) }
          if (!seen(cellKey(width, at))) break
          start = at
        }
        if (start.x !== x || start.y !== y)
          events.push({
            type: 'battle:notice',
            kind: 'water:trail',
            owner: 0,
            unit: '',
            x,
            y,
            amount: Math.max(3, Number(data.due ?? s.nextTick) - s.nextTick),
            trail: start,
          })
      }
      continue
    }
    if (type === 'game:ended') events.push({ type, winner: s.outcome!.winner })
    else if (
      type === 'objective:scored' &&
      typeof data.player === 'number' &&
      typeof data.score === 'number'
    ) {
      events.push({ type, player: data.player, score: data.score })
    } else if (type === 'unit:teleport' && economy && (data.owner === player || contact(data.entity))) {
      const { x, y, fromX, fromY, unit, owner } = data
      if (typeof unit === 'string' && typeof owner === 'number') {
        const cue = (kind: string, x: unknown, y: unknown) => {
          if (typeof x === 'number' && typeof y === 'number' && (owner === player || seen(y * width + x)))
            events.push({ type: 'battle:notice', kind, unit, owner, amount: 0, x, y })
        }
        cue('unit:warpout', fromX, fromY)
        cue('unit:teleport', x, y)
      }
    } else if (type === 'weapon:fragment' && economy && contact(data.source)) {
      const { x, y, aimX, aimY, due, weapon, owner } = data
      if (
        typeof x === 'number' &&
        typeof y === 'number' &&
        typeof aimX === 'number' &&
        typeof aimY === 'number' &&
        typeof due === 'number' &&
        typeof weapon === 'string' &&
        typeof owner === 'number' &&
        seen(y * width + x) &&
        seen(aimY * width + aimX)
      ) {
        const target = contact(data.target)
        events.push({
          type: 'battle:trace',
          x,
          y,
          aimX,
          aimY,
          weapon,
          due,
          fragmentOwner: owner,
          ...(target ? { destination: witness(target), target: target.id } : {}),
        })
      }
    } else if (
      type === 'unit:destroyed' ||
      type === 'unit:damaged' ||
      type === 'weapon:fired' ||
      type === 'weapon:impact' ||
      type === 'control:acquired' ||
      type === 'control:released'
    ) {
      const { x, y } = data
      if (
        typeof x === 'number' &&
        typeof y === 'number' &&
        (witnesses?.includes(player) || (persistent && seen(y * width + x)))
      ) {
        const hit = type === 'unit:damaged' || type === 'unit:destroyed'
        const unit = typeof data.unit === 'string' ? data.unit : ''
        const victim =
          hit &&
          economy &&
          unit &&
          typeof data.entity === 'number' &&
          typeof data.owner === 'number' &&
          rules.units[unit]
            ? {
                unit,
                id: data.entity,
                owner: data.owner,
                facing: Number(data.facing ?? 0),
                ...(data.deployed ? { deployed: true as const } : {}),
                subcell: Number(data.subcell ?? 0),
                ...(typeof data.crashDuration === 'number'
                  ? {
                      crash: {
                        x: Number(data.crashX),
                        y: Number(data.crashY),
                        duration: data.crashDuration,
                      },
                    }
                  : {}),
                airborne: rules.units[unit]!.movement === 'air' && !data.parked,
              }
            : undefined
        const known =
          victim &&
          (victim.owner === player ||
            contact(victim.id) ||
            (type === 'unit:destroyed' &&
              seen(y * width + x) &&
              !data.cloaked &&
              !rules.units[victim.unit]!.tags.some((k) =>
                ['stealth', 'camo', 'disguise', 'submerged'].includes(k),
              )))
        const weapon =
          typeof data.weapon === 'string' &&
          (type === 'weapon:impact' || hit) &&
          (contact(data.source) || data.publicCause === true)
            ? data.weapon
            : undefined
        const aim = type === 'weapon:impact' ? contact(data.target) : undefined
        const shooter = type === 'weapon:fired' ? contact(data.entity) : undefined
        const hitContact = known && contact(victim.id)
        const subject = hitContact
          ? witness(hitContact)
          : known
            ? victim
            : aim
              ? witness(aim)
              : shooter
                ? witness(shooter)
                : undefined
        events.push({
          type,
          x,
          y,
          ...(subject ? { subject } : {}),
          ...(weapon ? { weapon } : {}),
          ...(type === 'weapon:impact' && data.air === true ? { air: true } : {}),
        })
        if (economy && type === 'weapon:fired') {
          const { aimX, aimY, due, weapon } = data
          if (
            typeof aimX === 'number' &&
            typeof aimY === 'number' &&
            typeof due === 'number' &&
            typeof weapon === 'string' &&
            seen(aimY * width + aimX)
          ) {
            const actor = contact(data.entity),
              target = contact(data.target)
            if (actor)
              events.push({
                type: 'battle:trace',
                x,
                y,
                aimX,
                aimY,
                due,
                weapon,
                actor: actor.id,
                origin: witness(actor),
                ...(typeof data.planes === 'number' ? { planes: data.planes } : {}),
                ...(target ? { target: target.id, destination: witness(target) } : {}),
              })
          }
        }
      }
    } else if (
      economy &&
      typeof data.owner === 'number' &&
      ((data.owner === player &&
        [
          'production:accepted',
          'production:ready',
          'production:placed',
          'production:delivered',
          'building:entered',
          'production:lost',
          'plan:skipped',
          'building:captured',
          'building:infiltrated',
          'building:sold',
          'ability:ready',
          'harvest:delivered',
          'unit:deployed',
          'bridge:repaired',
          'crate:collected',
        ].includes(type)) ||
        (type === 'building:captured' && data.previous === player) ||
        (type === 'building:infiltrated' && data.infiltrator === player) ||
        type === 'player:defeated' ||
        ([
          'unit:panic',
          'bridge:collapsed',
          'ore:spawned',
          'ability:origin',
          'ability:mutation',
          'unit:packing',
        ].includes(type) &&
          typeof data.x === 'number' &&
          typeof data.y === 'number' &&
          seen(data.x + width * data.y)) ||
        ((type === 'ability:charging' || type === 'ability:ready') && data.broadcast === true) ||
        ((type === 'ability:launched' ||
          type === 'ability:activated' ||
          type === 'ability:takeoff' ||
          type === 'ability:impact' ||
          type === 'ability:cloud') &&
          (data.owner === player || ['strike', 'storm', 'control'].includes(String(data.ability)))))
    ) {
      // Publish identity changes with the synchronous owner view. The
      // independent notice channel may be delivered after several ticks.
      if (type === 'unit:deployed' && typeof data.previous === 'number') {
        const status = contact(data.entity)?.own?.status
        if (status) status.replaces = data.previous
      }
      events.push({
        type: 'battle:notice',
        kind: type,
        ...(type === 'production:delivered' && typeof data.factory === 'string'
          ? { factory: data.factory }
          : {}),
        owner: data.owner,
        unit: String(data.unit ?? data.ability ?? ''),
        ...(typeof data.heading === 'number' ? { heading: data.heading } : {}),
        amount: Number(data.amount ?? 0),
        x: Number(data.x ?? -1),
        y: Number(data.y ?? -1),
      })
    }
  }
  for (const row of pending) sealRow(row)
  return {
    view: {
      nextTick: s.nextTick,
      rows,
      info: {
        player,
        ...(economy ? { economy } : {}),
        scores: { ...s.globals.scores },
        visible,
        outcome: s.outcome ? structuredClone(s.outcome) : null,
      },
    },
    events,
  }
}
