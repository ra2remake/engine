import { direction } from './angles.js'
import { mayCollect } from './crates.js'
import { depositRevision } from './deposits.js'
import { surveys, updateSurvey, type Survey } from './survey.js'
import { planeBank, deploymentFrame } from './flight.js'
import { chargers } from './interaction.js'
import { careProvider, lanes } from './strategy.js'
import { parachuteHeight } from './parachute.js'
import type { PlanStep } from './plan.js'
import { liftMotion } from './displacement.js'
import { missilePosition, type MissilePose } from './trajectory.js'
import { observedTravel } from './travel.js'
export { observedTravel } from './travel.js'
import { sensorContact } from './detection.js'
import { submerged, disguise, concealed, cloakState } from './disguise.js'
import { building, unitLane } from './foundation.js'
import { allied } from './model.js'
import type { House, Field, Mission, BuildJob, Lane } from './strategy.js'
import { Vicinity } from './spatial.js'
import { exploredArea, exploredCell, SightMask, sightSources, directSight } from './visibility.js'
import { catalogue } from './catalogue.js'
import {
  landedEmplacement,
  level,
  center,
  incomeInterval,
  network,
  suppliedPower,
  psychicSonar,
  productionStep,
  tagged,
  buildingRepair,
  saleRefund,
} from './base.js'
import { rank, detects } from './targeting.js'
import type { DeepReadonly } from '../../packages/contracts/data.js'
import { check, freeze } from '../../packages/contracts/data.js'
import type { FrameResult, Outcome } from '../../packages/contracts/protocol.js'
import type { WorldState } from '../../packages/simulation/world.js'
import { sameData, type Projection, type View } from '../../packages/output/index.js'
import { CELL, distanceSquared, position, stage } from './model.js'
import { levelAt } from './radiation.js'
import type { Order, Point, Rules, Tactics, ReadActor } from './model.js'
import { cellKey } from './path.js'

/** Audience-only details. These never confer ownership or expose orders. */
interface Inspection {
  cargo: number
  value: number
  ammo: number
  aircraftReady?: number
  disguise?: { owner: number; type: string }
  used?: number
  crew?: { type: string; xp: number }[]
}
export interface Row extends Point {
  neutral?: string
  id: number
  owner: number
  type: string
  hp: number
  maxHp: number
  combat?: {
    /** View ticks. The first image of simulation tick T is displayed at T + 1. */
    missile?: MissilePose & {
      weapon: string
      dx: number
      dy: number
    }
    packingUntil?: number
    construction?: { start: number; end: number; reverse?: true }
    camouflaged?: true
    inspection?: Inspection
    surfaced?: true
    diving?: true
    diveDepth?: number
    bomb?: true
    c4?: true
    landing?: number
    inbound?: { heading: number; start: number }
    care?: 'hospital' | 'workshop'
    healedAt?: number
    proneAt?: number
    riseAt?: number
    panic?: true
    repairing?: true
    recharge?: { charge: number; paused: boolean }
    gate?: { start: number; end: number; air: boolean }
    takeoff?: { start: number; climb: number; end: number }
    hull?: number
    /** Visible turret direction in 1/256 turns. No predicted direction or target. */
    turretFacing?: number
    deploymentFrame?: number
    spinningBarrels?: true
    bank?: number
    hover?: number
    altitude?: number
    parked: boolean
    facing: number
    rank: number
    passengers: number
    occupiedSlots?: number
    exposedVehicle?: string
    bunker?: import('./bunker.js').BunkerEntry
    deployed: boolean
    warming?: boolean
    releaseAt?: number
    railEmpty?: boolean
    burstIndex?: number
    shield: boolean
    forceShield?: boolean
    // Status visuals describe the visible victim only. The source, expiry
    // tick, parasite owner and control chain are private simulation state.
    attached?: 'grapple' | 'infestation'
    erasing?: boolean
    leaping?: boolean
    lifted?: boolean
    tractor?: { target: number; weapon: string; start?: number }
    designating?: { target: number; weapon: string; start: number }
    phasing?: boolean
    draining?: boolean
    berserk?: boolean
    controlled?: boolean
    rest?: Point
    /** Continuous position, in leptons relative to the booked cell. */
    offset?: Point
    moving: Point | null
    disabled: boolean
    working: boolean
    /** Visible work pose only. No cargo, mine location or order is disclosed. */
    harvest?: 'load' | 'unload' | 'carry'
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
    status?: Inspection & {
      replaces?: number
      primary?: true
      abilityPaused?: boolean
      plan?: PlanStep[]
      mission: Mission | null
      pathBlocked?: true
      repairing: boolean
      awaitingFunds?: true
      bonusPending?: boolean
      repairSuppressed?: true
      saleValue?: number
      bomb?: boolean
      controlled?: boolean
      origin?: 'survivor' | 'airdrop'
      aircraftXP?: number[]
      firstPassenger?: string
      rally: Point | null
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
  storm?: 'approaching' | 'active'
  dominatorUntil?: number
  nextProduction?: Partial<Record<Lane, ReturnType<typeof productionStep>>>
  aircraft: number
  pads: number
  scenery?: Point[]
  intentLines?: { from: Point; to: Point; attack?: true }[]
  rubble?: (Point & { type: string })[]
  crates: Point[]
  crateLocked?: true
  hazards: { at: Point; until: number; range: number; intensity?: number }[]
  breached: number[]
  bridgeDamage: Record<number, number>
  satellite: boolean
  temporary?: number[]
  beams?: { a: Point; b: Point; temporal?: true }[]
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
  /** All houses, exclusively on the unrestricted overview. */
  standings?: {
    player: number
    credits: number
    income: number
    supply: number
    demand: number
    low: boolean
  }[]
  /** Visible seeker positions, without target ids or last-known coordinates. */
  seekers?: (Point & {
    z: number
    vx: number
    vy: number
    vz: number
    weapon: string
    owner: number
    age: number
  })[]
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
  displacement?: Point
  altitude?: number
  bank?: number
  hull?: number
  crash?: Point & {
    duration: number
    height?: number
    endOffset?: Point
    drift?: import('./flight.js').Drift
  }
  sinkTicks?: number
  debrisSeed?: number
  airborne: boolean
  deployed?: true
}
// A local camera remembers scouting for seats it isn't displaying. It
// needs the same filtered terrain and building silhouettes, but no unit
// animation, production catalogue, event stream or private missions.
export type ChartRow = Pick<Row, 'id' | 'owner' | 'type' | 'x' | 'y' | 'hp' | 'maxHp'> & {
  own?: true | NonNullable<Row['own']>
}
type ChartEconomy = Pick<
  EconomyView,
  'fields' | 'blind' | 'satellite' | 'temporary' | 'shroudedAt' | 'breached' | 'bridgeDamage'
>
export type Chart = View<ChartRow, Pick<Info, 'player' | 'visible'> & { economy?: ChartEconomy }>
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
      /** Attack on this side. Carries no attacker identity or location. */
      underAttack?: true
      blastX?: number
      blastY?: number
      blastZ?: number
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
      rewardUnit?: string
      owner: number
      unit: string
      trail?: Point
      bubble?: Point
      heading?: number
      amount: number
      x: number
      y: number
    }
  | {
      type: 'battle:trace'
      tracking?: true
      secondBarrel?: boolean
      turretFacing?: number
      bunkerVehicle?: string
      supportBeam?: true
      prismCount?: number
      arcHeight?: number
      dropX?: number
      dropY?: number
      dropHeight?: number
      actor?: number
      fragmentOwner?: number
      port?: number
      window?: number
      portFacing?: number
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
// Only data independent of observer identity may be shared here. The
// adapter projects a single committed frame for several seats. The next
// commit has a different immutable result even after a rewind. Never
// retain a world entity (the simulation lends those only for this call).
interface Publication {
  frame: FrameResult | undefined
  tick: number
  source: WeakSet<State>
  survey?: Survey
  meters: { supply: number; demand: number; low: boolean }[]
  publicRows: (Row | undefined)[]
  silhouettes: (ChartRow | undefined)[]
  groups: Map<number, boolean>
  reveals?: Map<number, Map<number, boolean>>
  facts: ReturnType<typeof frameFacts>
}

// Type flags come from the immutable briefing. A dynamic disguise, cloak
// or change of owner is still checked on the actor in every publication.
function chartType(rules: Rules, type: string) {
  const product = rules.strategy!.products[type]!
  const unit = rules.units[type]!
  const { tags } = unit
  const uniform = tags.includes('permanent-disguise'),
    dive = tags.includes('dive')
  return {
    unit,
    product,
    dive,
    uniform,
    worker: tags.includes('worker'),
    robot: tags.includes('robot'),
    submerged: tags.includes('submerged'),
    care: careProvider(product, tags),
    site: building(product) || uniform,
    single: product.width * product.height === 1,
    hidden:
      uniform || dive || !!product.camouflageDelay || tags.includes('stealth') || tags.includes('camo'),
    sensor:
      !!product.psychicDetectionRadius || type === 'satellite' || product.provides.includes('satellite'),
  } as const
}
type ChartType = ReturnType<typeof chartType>
type ChartTypes = Map<string, ChartType>
// Index only observer-independent facts, once per committed frame. Store
// indices and scalar values, never a borrowed world entity or hidden row.
function frameFacts(rules: Rules, s: State, shared = false, types: ChartTypes = new Map()) {
  // Only the absence of any concealment is observer independent.
  // Never cache whether an observer can see or identify a hidden unit.
  const ordinary =
    shared && s.players.length > 2 && s.players.some((id) => !allied(rules, id, s.players[0]!))
      ? new Uint8Array(s.entities.length)
      : undefined
  const repairingDocks = new Set<number>()
  const sites: number[] = []
  const owners: number[][] = []
  const power: number[][] = []
  const sensors: boolean[] = []
  const submerged: number[] = [],
    jammers: number[] = [],
    income: number[] = []
  const linked = new Set<number>()
  const links: { shooter: number; target: number; weapon: string; structural?: true; start?: number }[] =
    []
  const products = rules.strategy?.products
  const profiles: ChartType[] = []
  // Each seat usually rejects most of the roster. Keep the numeric anchor
  // and immutable dimensions close together for those visibility checks.
  const anchors = shared ? new Uint32Array(s.entities.length) : undefined
  for (let i = 0; i < s.entities.length; i++) {
    const e = s.entities[i]!,
      status = e.parts.service
    if (shared && e.owner) (owners[e.owner] ??= []).push(i)
    let type = types.get(e.type)
    if (products && !type) types.set(e.type, (type = chartType(rules, e.type)))
    if (type) profiles[i] = type
    if (anchors) anchors[i] = cellKey(rules.map.width, position(e))
    if (type && (type.site || status?.disguise)) sites.push(i)
    if (!status) continue
    const mission = status.mission
    if (mission?.kind === 'service') repairingDocks.add(mission.target)
    if (type) {
      const d = type.product
      if (shared && e.owner) {
        // Foreign grids and charts need only power, satellite providers
        // and psychic sensors. Do not count every tank in their factories.
        const sensor = type.sensor || status.grant === 'satellite'
        if (sensor) sensors[e.owner] = true
        if (sensor || d.power || d.extraPower) (power[e.owner] ??= []).push(i)
      }
      if (ordinary && !type.hidden && !status.disguise && !status.cloak) ordinary[i] = 1
      if (
        e.owner &&
        d.income &&
        status.frozenUntil <= s.nextTick &&
        (!d.needsEngineer || status.commissioned)
      )
        income[e.owner] =
          (income[e.owner] ?? 0) + Math.floor((d.income * 100) / incomeInterval(rules, d.incomeDelay))
      if (
        e.owner &&
        d.gapRadius &&
        status.disabledUntil <= s.nextTick &&
        status.frozenUntil <= s.nextTick
      )
        jammers.push(i)
      if (type.dive) submerged.push(i)
    }
    if (
      status.structuralBeam &&
      e.parts.order.kind === 'attack' &&
      status.lastTarget === e.parts.order.target
    ) {
      links.push({
        shooter: e.id,
        target: status.lastTarget,
        weapon: status.structuralBeam.weapon,
        start: status.structuralBeam.start,
        structural: true,
      })
      linked.add(e.id)
    }
    if (
      status.designation &&
      status.designation.finished === undefined &&
      status.disabledUntil <= s.nextTick &&
      status.frozenUntil <= s.nextTick &&
      e.parts.order.kind === 'attack' &&
      status.designation.target === e.parts.order.target
    ) {
      const weapon = products?.[e.type]?.secondary
      if (weapon && rules.strategy?.weapons[weapon]?.effect === 'airstrike') {
        links.push({
          shooter: e.id,
          target: status.designation.target,
          weapon,
          structural: true,
          start: status.designation.start ?? 0,
        })
        linked.add(e.id)
      }
    }
    if (status.lift && status.lift.course?.released === undefined) {
      links.push({
        shooter: status.lift.source,
        target: e.id,
        weapon: status.lift.weapon,
        start: status.lift.start,
      })
      linked.add(status.lift.source)
    }
    if (status.erasers)
      for (const { source, weapon } of status.erasers) {
        links.push({ shooter: source, target: e.id, weapon, structural: true })
        linked.add(source)
      }
  }
  const sources =
    shared && !s.globals.economy?.exploration ? sightSources(rules, s.players, s.entities) : undefined
  const bridges: [number, number][] = []
  const breaches: number[] = []
  const economy = s.globals.economy
  if (economy && rules.strategy) {
    for (const [key, damage] of Object.entries(economy.bridgeDamage)) bridges.push([Number(key), damage])
    for (const [key, damage] of Object.entries(economy.wallDamage))
      if (damage === rules.units[rules.map.match!.obstacles[Number(key)]!]!.hp) breaches.push(Number(key))
  }
  return {
    bridges,
    breaches,
    repairingDocks,
    submerged,
    jammers,
    income,
    links,
    linked,
    ordinary,
    sources,
    sites,
    owners,
    power,
    sensors,
    profiles,
    anchors,
  }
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
const stopped = { moving: null, travel: 0 } as const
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
function sameJob(old: BuildJob, job: DeepReadonly<BuildJob>) {
  // Waiting jobs typically have just the six required fields. A save
  // validates product, price, payment and progress. Also check that the
  // flags exist before inferring the shape from the number of keys.
  if (
    job.stuck !== undefined &&
    job.paused !== undefined &&
    Object.keys(job).length === 6 &&
    Object.keys(old).length === 6
  )
    return (
      old.type === job.type &&
      old.cost === job.cost &&
      old.paid === job.paid &&
      old.work === job.work &&
      old.stuck === job.stuck &&
      old.paused === job.paused
    )
  return sameData(old, job)
}
function ordersOf(
  queues: DeepReadonly<House['queues']>,
  cache: WeakMap<readonly BuildJob[], BuildJob[]>,
) {
  const result = {} as House['queues']
  for (const lane of lanes) {
    const line = queues[lane]
    if (line.length < 12) {
      result[lane] = line.map((job): Covered<BuildJob, never> => ({ ...job }))
      continue
    }
    // A queue may be paused, reordered or partially cancelled. Compare
    // each job before sharing a detached, immutable value across frames.
    const prior = cache.get(line)
    const next: BuildJob[] = []
    for (let i = 0; i < line.length; i++) {
      const job = line[i]!
      const old = prior?.[i]
      if (old && sameJob(old, job)) next.push(old)
      else next.push(Object.freeze<Covered<BuildJob, never>>({ ...job }))
    }
    Object.freeze(next)
    cache.set(line, next)
    result[lane] = next
  }
  return result
}
function missionOf(mission: DeepReadonly<Mission>): Mission {
  switch (mission.kind) {
    case 'unload':
      return { kind: 'unload', target: null }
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
    case 'kit':
    case 'enter':
    case 'service':
    case 'rearm':
      return { kind: mission.kind, target: mission.target }
  }
}
// Large bases contain many identical, stationary poses. Reuse only the
// finished value, never the result of a visibility or capability check.
// An extra field (including a new effect) always takes the full path.
const emptyDetail: Detail = Object.freeze({
  mission: null,
  rally: null,
  repairing: false,
  cargo: 0,
  value: 0,
  ammo: 0,
  charge: 0,
  grant: '',
  disabledUntil: 0,
  xp: 0,
})
const detailSize = Object.keys(emptyDetail).length
function emptyStatus(d: Detail) {
  return (
    d.mission === null &&
    d.rally === null &&
    d.repairing === false &&
    d.cargo === 0 &&
    d.value === 0 &&
    d.ammo === 0 &&
    d.charge === 0 &&
    d.grant === '' &&
    d.disabledUntil === 0 &&
    d.xp === 0 &&
    Object.keys(d).length === detailSize
  )
}
function restingPose(c: Combat, poses: Combat[]) {
  if (
    c.parked ||
    c.travel ||
    c.rank ||
    c.passengers ||
    c.deployed ||
    c.shield ||
    c.moving ||
    c.disabled ||
    c.working
  )
    return
  const { offset, hull, facing, subcell } = c
  // Eleven mandatory values, plus the optional hull and infantry offset.
  if (
    Object.keys(c).length !== 11 + Number(!!offset) + Number(hull !== undefined) ||
    (offset && Object.keys(offset).length !== 2)
  )
    return
  const slot = ((facing * 8 + subcell) * 4 + Number(!!offset) * 2 + Number(hull !== undefined)) & 255
  const last = poses[slot]
  if (
    last &&
    last.subcell === subcell &&
    last.facing === facing &&
    last.hull === hull &&
    last.offset?.x === offset?.x &&
    last.offset?.y === offset?.y
  )
    return last
  // The caller freezes new poses, including the offset, before publication.
  poses[slot] = c
  return undefined
}
function sealRow(row: Row, poses?: Combat[]) {
  // These two records have specialized children. The remaining topology
  // is checked here too, so a future sibling cannot bypass deep freezing.
  const { combat, own } = row
  const pose = combat && poses && restingPose(combat, poses)
  if (pose) row.combat = pose
  else if (combat) {
    // Named accesses keep the common mobile record on one fast path.
    // Point values are flat. Other capabilities can have nested effects.
    if (combat.moving) Object.freeze<Covered<Point, never>>(combat.moving)
    if (combat.rest) Object.freeze<Covered<Point, never>>(combat.rest)
    if (combat.offset) Object.freeze<Covered<Point, never>>(combat.offset)
    if (combat.construction) freeze(combat.construction)
    if (combat.missile) freeze(combat.missile)
    if (combat.inbound) freeze(combat.inbound)
    if (combat.recharge) freeze(combat.recharge)
    if (combat.gate) freeze(combat.gate)
    if (combat.bunker) freeze(combat.bunker)
    if (combat.takeoff) freeze(combat.takeoff)
    if (combat.tractor) freeze(combat.tractor)
    if (combat.designating) freeze(combat.designating)
    if (combat.inspection) freeze(combat.inspection)
    Object.freeze<
      Covered<
        Combat,
        | 'moving'
        | 'rest'
        | 'offset'
        | 'construction'
        | 'inbound'
        | 'recharge'
        | 'gate'
        | 'bunker'
        | 'takeoff'
        | 'tractor'
        | 'designating'
        | 'inspection'
        | 'missile'
      >
    >(combat)
  }
  if (own) {
    if (own.order !== idle) freeze(own.order)
    const detail = own.status
    if (detail && emptyStatus(detail)) own.status = emptyDetail
    else if (detail) {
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
// Geometry can be reused, not the result of any visibility test. Moving
// generators are keyed by id and replace their own previous footprint.
function coverage(width: number, height: number) {
  const footprints = new Map<number, { x: number; y: number; radius: number; cells: number[] }>()
  return (id: number, at: Point, radius: number) => {
    const cached = footprints.get(id)
    if (cached && cached.x === at.x && cached.y === at.y && cached.radius === radius) return cached.cells
    const cells: number[] = []
    for (let y = Math.max(0, at.y - radius); y <= Math.min(height - 1, at.y + radius); y++)
      for (let x = Math.max(0, at.x - radius); x <= Math.min(width - 1, at.x + radius); x++)
        if ((x - at.x) ** 2 + (y - at.y) ** 2 <= radius ** 2) cells.push(y * width + x)
    if (footprints.size >= 128) footprints.clear()
    footprints.set(id, { x: at.x, y: at.y, radius, cells })
    return cells
  }
}
// The union keeps generator and cell order, including overlapping disks.
// Test direct sight on every projection. Only rebuild the published list
// and membership set if the result actually changed for this seat.
function interference() {
  const empty = { cells: [] as number[], blocked: new Set<number>() }
  const seats = new Map<
    number,
    {
      disks: number[][]
      keys: number[]
      hidden: Uint8Array
      result: typeof empty
    }
  >()
  return (player: number, disks: number[][], direct: Pick<SightMask, 'has'>) => {
    if (!disks.length) return empty
    let entry = seats.get(player)
    if (
      !entry ||
      entry.disks.length !== disks.length ||
      disks.some((disk, i) => disk !== entry!.disks[i])
    ) {
      const keys = [...new Set(disks.flat())]
      entry = { disks, keys, hidden: new Uint8Array(keys.length), result: empty }
      seats.set(player, entry)
    }
    const { keys, hidden } = entry
    let changed = false
    for (let i = 0; i < keys.length; i++) {
      const value = direct.has(keys[i]!) ? 0 : 1
      if (value !== hidden[i]) {
        hidden[i] = value
        changed = true
      }
    }
    if (changed) {
      const cells = keys.filter((_, i) => hidden[i])
      Object.freeze(cells)
      entry.result = { cells, blocked: new Set(cells) }
    }
    return entry.result
  }
}
// A damaged span can cover hundreds of cells. Check actual damage and
// visibility before reusing the immutable record already held by this seat.
function bridgeReports() {
  const cache = new Map<number, { size: number; damage: Record<number, number> }>()
  return (player: number, bridges: [number, number][], seen: (key: number) => boolean) => {
    const previous = cache.get(player)
    if (previous) {
      let size = 0
      for (const [key, harm] of bridges) {
        if (!seen(key)) continue
        if (previous.damage[key] !== harm) {
          size = -1
          break
        }
        size++
      }
      if (size === previous.size) return previous.damage
    }
    const damage: Record<number, number> = {}
    let size = 0
    for (const [key, harm] of bridges)
      if (seen(key)) {
        damage[key] = harm
        size++
      }
    cache.set(player, { size, damage: Object.freeze(damage) })
    return damage
  }
}
function context(rules: Rules, survey?: ReturnType<typeof surveys>, bonusPricing = true) {
  return {
    poses: [] as Combat[],
    ownSites: [] as ChartRow[],
    otherSites: [] as ChartRow[],
    batches: new WeakMap<readonly BuildJob[], BuildJob[]>(),
    catalogue: catalogue(rules, bonusPricing),
    coverage: coverage(rules.map.width, rules.map.height),
    interference: interference(),
    bridges: bridgeReports(),
    masks: new Map<number, SightMask>(),
    flashes: new WeakMap<number[], { extras: Set<number>; visible: number[] }>(),
    survey,
    fields: new Map<
      number,
      { all: Field[]; visible: number[]; satellite: boolean; blind: ReadonlySet<number>; fields: Field[] }
    >(),
    publication: undefined as Publication | undefined,
  }
}

// A projector belongs to a single match. Old published data are never
// used as scratch space, even on a late grant or seat change.
export function createObserver(rules: Rules, bonusPricing = true) {
  const survey = surveys(rules.map.width)
  const seats = context(rules, survey, bonusPricing)
  const types: ChartTypes | undefined = Object.isFrozen(rules) ? new Map() : undefined
  let audience: ReturnType<typeof context> | undefined
  let followers: ReturnType<typeof context> | undefined
  function publication(s: State, frame?: FrameResult): Publication {
    // The audience and a seat may visit the same commit in either order.
    // Reuse the roster scan alone. All rows, masks and grants stay separate.
    const previous =
      seats.publication?.tick === s.nextTick && seats.publication.source.has(s)
        ? seats.publication
        : audience?.publication
    const current =
      previous &&
      previous.tick === s.nextTick &&
      previous.source.has(s) &&
      (!previous.frame || !frame || previous.frame === frame)
    return {
      frame,
      tick: s.nextTick,
      source: new WeakSet([s]),
      meters: [],
      publicRows: [],
      silhouettes: [],
      groups: new Map(),
      facts: current ? previous.facts : frameFacts(rules, s, true, types),
    }
  }
  function chart(s: State, player: number) {
    // A restored world can have the same tick as the previous one. Check
    // its identity without retaining a reference to the borrowed state.
    if (seats.publication?.tick !== s.nextTick || !seats.publication.source.has(s))
      seats.publication = publication(s)
    const result = project(rules, s, player, seats, undefined, false, 'chart')
    Object.freeze(result.info.visible)
    freeze(result)
    return result
  }
  const read = (s: State, player: number, frame?: FrameResult, overview = false, inspect = false) => {
    const cache = overview
      ? (audience ??= context(rules, survey, bonusPricing))
      : inspect
        ? (followers ??= context(rules, survey, bonusPricing))
        : seats
    if (frame && Object.isFrozen(frame) && frame.nextTick === s.nextTick && s.players.length > 1) {
      if (cache.publication?.frame !== frame || !cache.publication.source.has(s)) {
        cache.publication = publication(s, frame)
      }
    } else cache.publication = undefined
    const result = project(rules, s, player, cache, frame, overview, inspect ? 'inspect' : undefined)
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
  return Object.assign(read, { chart })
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
  overview?: boolean,
  mode?: 'inspect',
): Projection<Row, Info, Signal>
function project(
  rules: Rules,
  s: State,
  player: number,
  cache: ReturnType<typeof context>,
  frame: undefined,
  overview: false,
  mode: 'chart',
): Chart
function project(
  rules: Rules,
  s: State,
  player: number,
  cache: ReturnType<typeof context>,
  frame?: FrameResult,
  overview = false,
  mode?: 'inspect' | 'chart',
): Projection<Row, Info, Signal> | Chart {
  check(s.players.includes(player), 'UNKNOWN_PLAYER')
  const audience = overview || mode === 'inspect'
  const chart = mode === 'chart'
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
  const silhouettes: ChartRow[] = []
  const own = s.globals.economy?.houses[player]
  // Networks contain live actors. Share only the three public readings
  // needed for power indicators, foreign jammers, aircraft and weapons.
  const publication = cache.publication
  const meters = publication?.meters ?? []
  function actors(id: number, sightOnly: boolean) {
    if (!publication) return s.entities
    const byOwner = sightOnly ? publication.facts.power : publication.facts.owners
    return byOwner[id]?.map((i) => s.entities[i]!) ?? []
  }
  function meter(id: number) {
    const prior = meters[id]
    if (prior) return prior
    const house = s.globals.economy!.houses[id]!
    if (!publication) {
      const { supply, demand, low } = network(rules, s.entities, house, id, s.nextTick)
      return (meters[id] = { supply, demand, low })
    }
    const { power, profiles } = publication.facts
    let supply = 0,
      demand = 0
    for (const i of power[id] ?? []) {
      const actor = s.entities[i]!,
        status = actor.parts.service!
      if (
        actor.parts.missile ||
        status.wing ||
        status.disabledUntil > s.nextTick ||
        status.frozenUntil > s.nextTick
      )
        continue
      const { product, unit } = profiles[i]!
      if (product.power < 0) demand -= product.power
      if (product.power > 0 || product.extraPower) supply += suppliedPower(rules, actor, product, unit)
    }
    const offline = house.blackout > s.nextTick
    return (meters[id] = { supply: offline ? 0 : supply, demand, low: offline || demand > supply })
  }
  const lowPower = (id: number) => meter(id).low
  const needsPower =
    !chart || !publication || publication.facts.sensors[player] || own?.spyTech.includes('satellite')
  const local = own && needsPower ? actors(player, chart) : undefined
  const grid = own && local ? network(rules, local, own, player, s.nextTick) : null
  if (grid) meters[player] = { supply: grid.supply, demand: grid.demand, low: grid.low }
  const persistent = rules.map.match?.fogOfWar === false
  const satellite =
      overview ||
      (persistent && !!rules.map.match?.explored && !own?.shroudedAt) ||
      !!grid?.providers.has('satellite') ||
      (own?.revealUntil ?? 0) > s.nextTick,
    disks: number[][] = []
  // Direct allied sight and scans use the same circles. A satellite,
  // exploration history and gaps remain independent for every observer.
  const keys = !satellite && !memory,
    prepared = publication?.groups.get(group)
  const direct = memory && directSight(memory, s.nextTick)
  if (!direct && (prepared === undefined || (!prepared && keys))) {
    mask.refresh(player, s.entities, scans, keys, publication?.facts.sources?.get(player))
    publication?.groups.set(group, keys)
  }
  const {
    bridges,
    breaches,
    repairingDocks,
    submerged: divers,
    jammers,
    income,
    links,
    linked,
    sites,
    profiles,
    anchors,
    ordinary: unmasked,
  } = publication?.facts ?? frameFacts(rules, s)
  const fundsPerPeriod = income[player] ?? 0
  if (!overview && (satellite || memory))
    for (const index of jammers) {
      const actor = s.entities[index]!
      if (allied(rules, player, actor.owner) || lowPower(actor.owner)) continue
      const d = rules.strategy!.products[actor.type]!
      disks.push(cache.coverage(actor.id, center(rules, actor), d.gapRadius))
    }
  const jammed = cache.interference(player, disks, direct ?? mask)
  let blind = jammed.blocked
  function reveal(key: number) {
    if (!blind.has(key)) return
    // Firing and sonar are temporary. Never write to a stored blind set.
    if (blind === jammed.blocked) blind = new Set(blind)
    blind.delete(key)
  }
  // Firing grants a short-lived view, never exploration. Keep the normal
  // survey cache independent of each shot and publish only the extra cells.
  const history = memory && mask.exploration(memory, blind, jammed.cells)
  const ordinary = history ? history.cells : mask.visible
  const exposed = new Set<number>()
  const unobstructed = satellite && !blind.size
  const seen = (key: number) =>
    unobstructed ||
    (!direct && mask.has(key)) ||
    (exposed.size > 0 && exposed.has(key)) ||
    ((satellite || exploredCell(memory, key)) && (!blind.size || !blind.has(key)))
  for (const site of temporary ?? []) {
    for (let y = Math.max(0, site.y - 1); y < Math.min(height, site.y + site.height + 1); y++)
      for (let x = Math.max(0, site.x - 1); x < Math.min(width, site.x + site.width + 1); x++) {
        const key = y * width + x
        if (!seen(key)) {
          exposed.add(key)
          reveal(key)
        }
      }
  }
  // Only an active psychic array grants a temporary remote contact.
  // Ordinary mobile sonar still requires line of sight.
  let detectors: Vicinity<ReadActor> | undefined
  if (!rules.strategy?.timing || grid?.psychic?.length)
    for (const index of divers) {
      const e = s.entities[index]!
      const k = cellKey(width, position(e))
      if (
        !seen(k) &&
        (rules.strategy?.timing
          ? !!grid && !allied(rules, player, e.owner) && psychicSonar(rules, grid, position(e))
          : detected(e, false))
      ) {
        exposed.add(k)
        reveal(k)
      }
    }
  // A burst can reveal the same cells for several ticks or to several
  // allies. Reuse only the sorted union of the exact same baseline and
  // extras. Each seat keeps its own ordered temporary contacts.
  let visible = ordinary
  if (exposed.size) {
    const last = cache.flashes.get(ordinary)
    if (last && last.extras.size === exposed.size && [...exposed].every((key) => last.extras.has(key)))
      visible = last.visible
    else {
      visible = [...ordinary, ...exposed].sort((a, b) => a - b)
      if (cache.survey) cache.flashes.set(ordinary, { extras: exposed, visible })
    }
  }
  // Only a committed exploration pass guarantees that direct sight is in
  // this history. Its words exclude jammed cells and temporary reveals.
  const packed = direct && !satellite && !exposed.size ? history?.words : undefined
  let economy: EconomyView | undefined
  let chartEconomy: ChartEconomy | undefined
  if (own && rules.strategy) {
    const deposits = s.globals.economy!.deposits
    let fields: Field[] = []
    // Numeric deposit keys are already in cell order. For a large,
    // ordered survey, visit the sparse deposits instead of every cell.
    // Ordinary line of sight retains the original mask encounter order.
    if (satellite || ((memory || exposed.size) && visible.length > 1024)) {
      const survey: Survey = cache.publication?.survey ??
        cache.survey?.(deposits) ?? { all: Object.values(deposits).map((f) => ({ ...f })) }
      const { all } = survey
      if (cache.publication) cache.publication.survey = survey
      const prior = cache.fields.get(player)
      const unchanged =
        prior &&
        prior.satellite === satellite &&
        (satellite ? prior.blind === blind : prior.visible === visible)
      if (satellite && !blind.size) fields = all
      else if (unchanged && prior.all === all) fields = prior.fields
      else if (unchanged && survey.changed && prior.all === survey.previous) {
        fields = updateSurvey(width, prior.fields, deposits, survey.changed)
        prior.all = all
        prior.fields = fields
      } else {
        // The shared mineral survey is frozen. Visit it without invoking
        // Array.filter's callback for each ore cell on each seat.
        for (let i = 0; i < all.length; i++) {
          const f = all[i]!
          const key = cellKey(width, f)
          if (packed ? exploredCell(packed, key) : satellite ? !blind.has(key) : seen(key)) fields.push(f)
        }
        if (cache.survey) {
          Object.freeze(fields)
          // Identity reuse is valid for a committed simulation's exploration
          // words. Detached test snapshots can supply arbitrary direct sight.
          if (satellite || depositRevision(deposits))
            cache.fields.set(player, {
              all,
              visible,
              satellite,
              blind,
              fields,
            })
        }
      }
    } else
      for (const k of memory || exposed.size ? visible : mask.keys)
        if (deposits[k]) fields.push({ ...deposits[k]! })
    const breached = breaches.filter(seen)
    const bridgeDamage = cache.bridges(player, bridges, seen)
    if (chart) {
      chartEconomy = {
        fields,
        breached,
        bridgeDamage,
        satellite,
        blind: blind === jammed.blocked ? jammed.cells : [...blind],
        ...(exposed.size ? { temporary: [...exposed] } : {}),
        ...(own.shroudedAt !== undefined ? { shroudedAt: own.shroudedAt } : {}),
      }
    } else if (grid) {
      const { supply, demand, low, radar, pads, aircraft } = grid
      const { available, locked, prices } = cache.catalogue(player, own, grid)
      const rubble =
        s.globals.economy!.rubble &&
        Object.values(s.globals.economy!.rubble)
          .filter((p) => seen(cellKey(width, p)))
          .map((p) => ({ ...p }))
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
      // Derive the public weather from the scheduled strike, including the
      // final clouds. Rejoining or switching seats needs no earlier notices.
      const weather = s.globals.economy!.strikes.find((event) => event.ability === 'storm')
      const dominatorUntil = s.globals.economy!.dominatorUntil
      const activeStorm = weather && weather.at < s.nextTick
      economy = {
        ...own,
        primary: Object.fromEntries(
          [...grid.factories]
            .filter(([lane]) => lane !== 'structure' && lane !== 'defense')
            .map(([lane, factories]) => [lane, factories[0]!.id]),
        ),
        spyTech: [...own.spyTech],
        queues: ordersOf(own.queues, cache.batches),
        breached,
        ...(rubble?.length ? { rubble } : {}),
        crates,
        ...(rules.map.match?.soloCrates && !mayCollect({ rules, state: s }, player)
          ? { crateLocked: true }
          : {}),
        hazards,
        bridgeDamage,
        satellite,
        blind: blind === jammed.blocked ? jammed.cells : [...blind],
        ...(exposed.size ? { temporary: [...exposed] } : {}),
        prices,
        available,
        locked,
        supply,
        demand,
        low,
        ...(dominatorUntil && dominatorUntil > s.nextTick ? { dominatorUntil } : {}),
        radar: !activeStorm && (overview || radar),
        ...(weather ? { storm: activeStorm ? 'active' : 'approaching' } : {}),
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
      for (const [lane, factories] of grid.factories) {
        const job = own.queues[lane][0]
        if (!job || job.stuck || job.work >= rules.strategy.products[job.type]!.time * 1000) continue
        const step = productionStep(rules, grid, job, factories.length)
        if (step.paid - job.paid <= own.credits) (economy.nextProduction ??= {})[lane] = step
      }
    }
  }
  function detected(e: ReadActor, masked: boolean) {
    if (!masked && grid && tagged(rules, e.type, 'dive') && psychicSonar(rules, grid, position(e)))
      return true
    // Personal sonar was checked above. Teammates share the same
    // detectors, but disguise and stealth use different tests.
    const team = rules.map.match?.teams[player]
    if (!publication || !team) return inRange(e, masked)
    const reveals = (publication.reveals ??= new Map())
    let checks = reveals.get(team)
    if (!checks) reveals.set(team, (checks = new Map()))
    const key = masked ? -e.id : e.id
    const prior = checks.get(key)
    if (prior !== undefined) return prior
    const value = inRange(e, masked)
    checks.set(key, value)
    return value
  }
  function inRange(e: ReadActor, masked: boolean) {
    // Mobile devices do not contribute to the disguise counters.
    if (masked && rules.strategy?.timing)
      return sensorContact(rules, s.globals.economy?.detectors, player, position(e), [], true)
    // A solo seat already has its complete, ordered roster for the grid.
    // Chart-only grids omit mobile detectors. Teams need all allied units.
    detectors ??= new Vicinity(
      rules,
      publication && local && !chart && !rules.map.match?.teams[player]
        ? local.filter((a) => !a.parts.missile)
        : s.entities.filter((a) => !a.parts.missile && allied(rules, player, a.owner)),
    )
    const at = position(e)
    if (rules.strategy?.timing && (masked || tagged(rules, e.type, 'stealth') || e.parts.service?.cloak))
      return sensorContact(rules, s.globals.economy?.detectors, player, at, detectors.viewers(at), masked)
    return detectors.viewers(at).some((a) => {
      return detects(
        rules,
        a,
        e,
        masked,
        !tagged(rules, a.type, 'radar') ||
          !!(a.owner && (a.parts.service?.disabledUntil ?? 0) <= s.nextTick && !lowPower(a.owner)),
        distanceSquared(center(rules, a), at),
      )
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
      else sealRow(row, cache.poses)
    }
    rows.push(row)
  }
  const count = chart ? sites.length : s.entities.length
  for (let index = 0; index < count; index++) {
    const i = chart ? sites[index]! : index
    const e = s.entities[i]!
    const profile = profiles[i]
    // Reject the many unseen one-cell actors before looking up their
    // product, concealment rules or status. A building may extend into sight.
    if (!unobstructed && (e.owner !== player || !rules.strategy)) {
      const key = anchors ? anchors[i]! : cellKey(width, position(e))
      if (!(packed ? exploredCell(packed, key) : seen(key))) {
        if (!profile || profile.single) continue
        const box = profile.product
        if (
          packed
            ? !exploredArea(packed, key, width, box.width, box.height)
            : !mask.intersects(position(e), box.width, box.height, seen)
        )
          continue
      }
    }
    // Check sight even for shared rows. Foreign uniforms, hidden enemies
    // and beam sources must pass through this observer's full projection.
    const outline = chart ? publication?.silhouettes[i] : undefined
    if (outline && outline.owner !== player) {
      silhouettes.push(outline)
      continue
    }
    const contact = publication?.publicRows[i]
    if (contact && contact.owner !== player && (unmasked?.[i] || allied(rules, player, contact.owner))) {
      if (chart) silhouettes.push(contact)
      else rows.push(contact)
      continue
    }
    const d = profile?.product,
      status = e.parts.service
    if (status?.mineRestUntil !== undefined) continue
    const hostile = !unmasked?.[i] && !audience && !!d && !allied(rules, player, e.owner)
    const cover =
      d && !unmasked?.[i] && (hostile || d.camouflageDelay) ? disguise(rules, e, s.nextTick) : undefined
    let masked: { owner: number; type: string } | undefined
    if (hostile && cover && cover !== 'tree') {
      if (!rules.strategy?.timing || !detected(e, true)) masked = cover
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
      if (chart) silhouettes.push(other)
      else rows.push(other)
      continue
    }
    const unit = profile?.unit ?? rules.units[e.type]!,
      { health } = e.parts
    const cell = position(e)
    const owned =
      e.owner === player &&
      !e.parts.missile &&
      !status?.sortie &&
      !status?.wing &&
      !(status?.factory && (profile?.worker ?? tagged(rules, e.type, 'worker')))
    // A chart is only a building silhouette. Reuse its frozen scalars
    // after this seat's full visibility and identity tests. No orders,
    // animation, private observations or references to live actors.
    const outlines = chart && !masked ? (owned ? cache.ownSites : cache.otherSites) : undefined
    const last = outlines?.[i]
    if (
      last &&
      last.id === e.id &&
      last.type === e.type &&
      last.owner === e.owner &&
      last.hp === health.hp &&
      last.maxHp === unit.hp &&
      last.x === cell.x &&
      last.y === cell.y
    ) {
      silhouettes.push(last)
      if (publication && !owned && unmasked?.[i]) publication.silhouettes[i] = last
      continue
    }
    const row: Row = {
      id: e.id,
      type: e.type,
      owner: e.owner,
      hp: health.hp,
      maxHp: unit.hp,
      x: cell.x,
      y: cell.y,
    }
    if (masked) {
      row.type = masked.type
      row.owner = masked.owner
      row.maxHp = rules.units[row.type]!.hp
      row.hp =
        health.hp === unit.hp
          ? row.maxHp
          : Math.max(1, Math.min(row.maxHp - 1, Math.ceil((health.hp * row.maxHp) / unit.hp)))
    }
    if (chart) {
      if (building(rules.strategy!.products[row.type]!)) {
        const contact: ChartRow = row
        if (owned) contact.own = true
        silhouettes.push(Object.freeze(contact))
        if (outlines) outlines[i] = contact
        if (publication && !owned && unmasked?.[i]) publication.silhouettes[i] = contact
      }
      continue
    }
    complete(row, e, profile, owned, !!masked, cover === 'tree')
    publish(row)
    if (shared) shared[i] = row
  }
  if (chart) {
    Object.freeze(silhouettes)
    return {
      nextTick: s.nextTick,
      rows: silhouettes,
      info: { player, visible, ...(chartEconomy ? { economy: chartEconomy } : {}) },
    }
  }
  const result = report(rules, s, player, frame, {
    rows,
    visible,
    economy,
    grid,
    overview,
    seen,
    attacks,
    links,
    pending,
  })
  if (overview && grid) {
    result.view.info.standings = s.players.map((id) => {
      const house = s.globals.economy!.houses[id]!
      const { supply, demand, low } = meter(id)
      return {
        player: id,
        credits: house.credits,
        income: house.harvested + house.passiveIncome,
        supply,
        demand,
        low,
      }
    })
  }
  return result

  // Only full observations need private orders, movement, weapon poses and
  // status. Keep this work off the building-memory and rejected-contact paths.
  function complete(
    row: Row,
    e: ReadActor,
    profile: ChartType | undefined,
    owned: boolean,
    masked: boolean,
    tree: boolean,
  ) {
    const { weapon, health, order, control, service: status, motor } = e.parts
    const unit = profile?.unit ?? rules.units[e.type]!,
      cell = position(e)
    if (cell.under) row.under = true
    if (!e.owner && status?.neutral) row.neutral = status.neutral
    if (owned)
      row.own = {
        order:
          order.kind === 'idle' && cache.survey
            ? idle
            : 'destination' in order
              ? { ...order, destination: { ...order.destination } }
              : { ...order },
        stage: weapon.spool?.stage ?? stage(unit, weapon.heat),
        heat: weapon.heat,
        readyAt: weapon.readyAt,
        fireAt: weapon.fireAt,
        controllers: control.links.length,
      }
    if (status && profile) {
      const { product: d, worker } = profile
      const halt = status.halt
      const { moving, travel } =
        halt || motor.next || order.kind === 'move'
          ? observedTravel(rules, e, s.globals.economy?.bridgeDamage)
          : stopped
      const course =
        status.wing?.course ?? status.sortie?.course ?? status.flight?.fighter ?? status.flight?.disc
      const leap = status.leap
      const t = leap ? Math.min(1, (s.nextTick - leap.start) / (leap.due - leap.start)) : 0
      // Accelerating jump projectiles advance much less at launch.
      // Only the displayed offset is public, never the future destination.
      const entering = status.mission?.kind === 'enter' ? status.mission : undefined
      const foot = entering?.step
      const takeoff = status.flight?.origin
      const launchOffset =
        takeoff && moving
          ? {
              x: Math.round(takeoff.x + (((moving.x - cell.x) * 256 - takeoff.x) * travel) / 1000),
              y: Math.round(takeoff.y + (((moving.y - cell.y) * 256 - takeoff.y) * travel) / 1000),
            }
          : takeoff
      const into =
        foot && entering?.enterAt !== undefined
          ? Math.max(
              0,
              Math.min(
                256,
                Math.floor(((s.nextTick - 1 - foot.start) * 256) / (entering.enterAt - foot.start)),
              ),
            )
          : 0
      const offset = leap
        ? {
            x: Math.round(leap.from.x + (leap.to.x - leap.from.x) * t * t),
            y: Math.round(leap.from.y + (leap.to.y - leap.from.y) * t * t),
          }
        : course
          ? { x: course.x - cell.x * 256, y: course.y - cell.y * 256 }
          : foot
            ? { x: (status.walk?.x ?? 0) + foot.x * into, y: (status.walk?.y ?? 0) + foot.y * into }
            : launchOffset
              ? { ...launchOffset }
              : status.walk
                ? { x: status.walk.x, y: status.walk.y }
                : null
      if (masked) {
        row.combat = {
          // A copied jump infantry uniform walks on the ground.
          ...(offset ? { offset } : {}),
          parked: rules.units[row.type]!.movement === 'air',
          travel,
          subcell: status.subcell,
          facing: status.facing,
          rank: 0,
          passengers: 0,
          deployed: false,
          shield: false,
          moving: !leap && !halt && moving ? { ...moving } : null,
          ...(halt ? { rest: { ...halt.to } } : {}),
          disabled: false,
          working: false,
        }
        return
      }
      // Keep the common mobile record in one shape. Optional capabilities
      // are projected explicitly so a new service field is private by default.
      const { tags } = unit,
        now = s.nextTick
      const gather = status.mission?.kind === 'gather' ? status.mission : undefined
      const stationary = order.kind === 'idle' && !moving
      const loading = gather && stationary && (gather.phase === 'loading' || gather.phase === 'finishing')
      const unloading = !worker && stationary && gather?.phase === 'unloading'
      const combat: NonNullable<Row['combat']> = {
        ...(offset ? { offset } : {}),
        parked:
          status.parked || (!!status.deployed && !status.flight?.height && landedEmplacement(rules, e)),
        travel: leap ? 0 : travel,
        subcell: status.subcell,
        facing: status.facing,
        rank: status.xp ? rank(rules, e) : 0,
        passengers: status.sortie?.course?.cargo?.count ?? status.passengers.length,
        deployed: status.deployed,
        shield: status.shieldUntil > now,
        moving: !leap && !halt && moving ? { ...moving } : null,
        disabled:
          (economy?.storm === 'active' && tags.includes('radar')) ||
          !!leap ||
          status.frozenUntil > now ||
          !!status.lift ||
          status.disabledUntil > now ||
          !!(e.owner && !row.own && d.powered && d.producers.includes('aircraft') && lowPower(e.owner)) ||
          !!(
            row.own &&
            ((d.powered &&
              !tags.includes('satellite') &&
              grid?.low &&
              !(tags.includes('overpowerable') && chargers(rules, s.entities, e, now) >= 2)) ||
              (profile.robot && (grid?.low || !grid?.providers.has('robot-control'))))
          ),
        working:
          repairingDocks.has(e.id) ||
          (rules.strategy?.timing
            ? !!loading || unloading
            : !!gather?.target && order.kind === 'idle' && status.workAt > now),
      }
      if (loading) combat.harvest = 'load'
      else if (unloading) combat.harvest = 'unload'
      else if (worker && gather?.returning && status.cargo >= d.storage) combat.harvest = 'carry'
      row.combat = combat
      if (course) {
        combat.hull = (direction(course) >>> 8) & 255
        if (d.fixedWing && course.remaining && status.flight?.height && d.rollAngle)
          combat.bank = planeBank(course, d.rollAngle)
      } else if (status.hull !== undefined) combat.hull = status.hull
      if (status.turret && (tags.includes('turret') || status.bunker || d.turretRate)) {
        const { bearing, step, until } = status.turret
        const current = (bearing - step * Math.max(0, until - Math.max(0, now - 1))) & 65535
        combat.turretFacing = ((current + 128) >>> 8) & 255
      } else if (d.turretRate && rules.strategy?.timing) combat.turretFacing = 0
      if (status.deployment && d.deployment && now > status.deployment.start) {
        combat.deploymentFrame = deploymentFrame(status.deployment, d.deployment, now - 1)
      }
      if (weapon.spool && (weapon.spool.active || weapon.heat > 0)) combat.spinningBarrels = true
      if (status.hover) combat.hover = status.hover.height
      if (status.flight) combat.altitude = status.flight.height
      if (tree && (audience || allied(rules, e.owner, player))) combat.camouflaged = true
      if (status.repairing) combat.repairing = true
      // An air command can lose its radar while Airborne keeps charging.
      const abilityPaused = !!(
        e.owner &&
        d.special &&
        ((status.buildUntil ?? 0) > now ||
          status.disabledUntil > now ||
          status.frozenUntil > now ||
          ((d.abilityPowered ?? d.powered) && lowPower(e.owner)))
      )
      if (e.owner && d.special && tags.includes('superweapon'))
        combat.recharge = { charge: status.charge, paused: abilityPaused }
      if (status.gate)
        combat.gate = { start: status.gate.start + 1, end: status.gate.end + 1, air: status.gate.air }
      if (status.takeoff)
        combat.takeoff = {
          start: status.takeoff.start + 1,
          climb: status.takeoff.climb + 1,
          end: status.takeoff.end + 1,
        }
      if (status.sale && d.sellDelay)
        combat.construction = {
          start: status.sale.start + 1,
          end: status.sale.start + 1 + d.sellDelay,
          reverse: true,
        }
      const mineTime = d.worker && rules.strategy?.timing?.slaveMiner?.transformDelay
      if (status.buildUntil !== undefined && d.buildup)
        combat.construction = {
          start: status.buildUntil + 1 - (mineTime || d.buildup),
          end: status.buildUntil + 1,
        }
      if (status.minePackingAt !== undefined && mineTime)
        combat.construction = {
          start: status.minePackingAt + 1 - mineTime,
          end: status.minePackingAt + 1,
          reverse: true,
        }
      if (status.fear && !status.deployed && !status.lift) {
        const f = status.fear
        if (f.down !== undefined) combat.proneAt = f.down
        if (f.up !== undefined && now <= f.up + 10) combat.riseAt = f.up
        if (d.fraidyCat && f.until - now >= 199 && moving) combat.panic = true
      }
      if (status.bomb) combat.bomb = true
      if (status.c4) combat.c4 = true
      if (status.sortie?.approach && status.sortie.approach.start + 45 > now)
        combat.inbound = { ...status.sortie.approach }
      if (status.droppingUntil && status.droppingUntil > now) {
        combat.landing = status.droppingUntil
        if (rules.strategy?.timing?.parachuteMaxFallRate)
          combat.altitude = parachuteHeight(rules.strategy.timing, status.droppingUntil - now)
      }
      const provider = profile.care
      if (provider && e.owner === player && grid?.providers.has(provider)) {
        combat.care = provider
        if (status.healedAt) combat.healedAt = status.healedAt
      }
      if (e.parts.missile) {
        const { from, shot } = e.parts.missile
        const launchLevel = level(rules, from)
        const { x, y, ...motion } = missilePosition(rules, e, now - 1, {
          ground: (level(rules, cell) - launchLevel) * 104,
          rise: (level(rules, shot) - launchLevel) * 104,
        })
        combat.missile = {
          weapon: e.parts.missile.shot.weapon,
          ...motion,
          dx: x - cell.x,
          dy: y - cell.y,
        }
      }
      if (profile.dive) {
        if (submerged(e, now)) combat.diving = true
        else combat.surfaced = true
        // The visible portion of a dive lasts half the cloak stages.
        // Sonar and targeting still use the simulation's visibility state.
        if (rules.strategy?.timing && status.surfacedUntil !== undefined) {
          const phase = cloakState(e, now),
            stages = rules.strategy.cloakingStages ?? 9,
            speed = d.cloakingSpeed ?? 1
          const depth =
            phase === 2
              ? 1
              : phase === 0
                ? 0
                : phase === 3
                  ? (status.revealedAt! - now) / Math.max(1, (stages - 1) * speed)
                  : 1 - (status.surfacedUntil - now) / Math.max(1, Math.ceil(stages / 2) * speed)
          combat.diveDepth = Math.max(0, Math.min(100, Math.round(100 * depth)))
        }
      } else if (profile.submerged && weapon.readyAt > now) combat.surfaced = true
      // Vehicles may take several slots. Only the aggregate is public.
      if (
        status.passengers.length &&
        !tags.includes('bio') &&
        !tags.includes('unit-absorb') &&
        !tags.includes('tankbunker')
      ) {
        const used = status.passengers.reduce(
          (sum, rider) => sum + rules.strategy!.products[rider.type]!.size,
          0,
        )
        if (used !== status.passengers.length) combat.occupiedSlots = used
      }
      if (status.passengers[0] && tags.includes('tankbunker')) {
        combat.exposedVehicle = status.passengers[0].type
        const gate = status.bunker
        if (gate) combat.bunker = { ...gate, from: { ...gate.from }, door: { ...gate.door } }
      }
      if (status.siphon && status.siphon.until > now) combat.draining = true
      if (leap) combat.leaping = true
      if (status.infected)
        combat.attached =
          rules.strategy!.products[status.infected.type]?.group === 'naval' ? 'grapple' : 'infestation'
      if (status.frozenUntil > now) combat.erasing = true
      if (status.disabledUntil > now && tags.includes('chronojump')) combat.phasing = true
      if (status.chaosUntil > now) combat.berserk = true
      if (control.controller !== null) combat.controlled = true
      const launcher = status.deckPhase !== undefined && !d.airWing
      // NoSpawnAlt represents all tubes empty. A launch in progress
      // does not remove a missile still waiting in the second tube.
      if (launcher) combat.railEmpty = !status.burst && weapon.readyAt > now + 20
      const charge = status.assisting?.at ?? weapon.fireAt
      if (charge !== null) {
        if (!launcher) combat.warming = true
        combat.releaseAt = charge + 1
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
      const uniform = audience && profile.uniform ? disguise(rules, e, now) : status.disguise
      if (
        audience &&
        !row.own &&
        e.owner &&
        !e.parts.missile &&
        (d.storage || d.ammo || d.airWing || uniform || d.occupants || status.passengers.length)
      ) {
        const detail: Inspection = { cargo: status.cargo, value: status.cargoValue, ammo: status.ammo }
        if (uniform && uniform !== 'tree') detail.disguise = { ...uniform }
        if (d.airWing)
          detail.aircraftReady =
            status.hangar?.filter((b) => !b.plane && b.readyAt <= now).length ?? d.airWing.size
        if (status.passengers.length) {
          detail.used = combat.occupiedSlots ?? status.passengers.length
          detail.crew = status.passengers.map(({ type, xp }) => ({ type, xp }))
        }
        combat.inspection = detail
      }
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
        if (d.special) detail.abilityPaused = abilityPaused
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
        if (d.sellable && grid) detail.saleValue = status.sale?.amount ?? saleRefund(rules, e, grid)
        if (d.bonus) detail.bonusPending = !status.initialized
        row.own.status = detail
        if (status.attacker && now - status.lastHit <= 6 * rules.tickRate)
          attacks.push({ site: e.id, source: status.attacker })
        const lane = d.producers.length && unitLane(d)
        if (lane && grid?.factories.get(lane)?.[0]?.id === e.id) detail.primary = true
        if (uniform && uniform !== 'tree') detail.disguise = { ...uniform }
        if (status.repairing && own && own.credits < buildingRepair(rules, e.type, health.hp).cost)
          detail.awaitingFunds = true
        if (status.repairSuppressed) detail.repairSuppressed = true
        if (status.bomb) detail.bomb = true
        if (control.controller !== null) detail.controlled = true
        if (status.passengers.length) {
          detail.firstPassenger = status.passengers[0]!.type
          detail.crew = status.passengers.map(({ type, xp }) => ({ type, xp }))
          detail.used = combat.occupiedSlots ?? status.passengers.length
        }
        if (status.plan)
          detail.plan = [
            ...(status.plan.active ? [status.plan.active] : []),
            ...status.plan.remaining,
          ].map((step) => ({ type: step.type, args: { ...step.args } }))
      }
    }
  }
}
// Resolve references only after the authorized rows are complete. Contacts
// and links are scoped to this observer even on the shared publication path.
function report(
  rules: Rules,
  s: State,
  player: number,
  frame: FrameResult | undefined,
  {
    rows,
    visible,
    economy,
    grid,
    overview,
    seen,
    attacks,
    links,
    pending,
  }: {
    rows: Row[]
    visible: number[]
    economy: EconomyView | undefined
    grid: ReturnType<typeof network> | null
    overview: boolean
    seen: (key: number) => boolean
    attacks: { site: number; source: number }[]
    links: Publication['facts']['links']
    pending: Row[]
  },
): Projection<Row, Info, Signal> {
  const { width } = rules.map
  const persistent = rules.map.match?.fogOfWar === false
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
  // 0x43b150 / 0x4dc340: the active target or destination must be in
  // an online sensor's circle, including its edge. The warning can start
  // in fog. Publish only the two points, never hidden identities or queues.
  if (economy && !overview && grid?.psychic?.length) {
    const sites = grid.psychic.map((site) => ({
      at: center(rules, site),
      radius: (rules.strategy!.products[site.type]!.psychicDetectionRadius! * CELL) ** 2,
    }))
    for (const actor of s.entities) {
      const { order } = actor.parts
      if (
        order.kind === 'idle' ||
        !actor.owner ||
        allied(rules, player, actor.owner) ||
        actor.parts.missile ||
        !rules.units[actor.type]!.speed
      )
        continue
      const source = contact(actor.id)
      if (source && (source.type !== actor.type || source.owner !== actor.owner)) continue
      const victim = order.kind === 'attack' ? byId(s.entities, order.target) : undefined
      if (order.kind === 'attack' && !victim) continue
      const from = { x: position(actor).x, y: position(actor).y }
      const to =
        order.kind === 'attack'
          ? center(rules, victim!)
          : { x: order.destination.x, y: order.destination.y }
      if (!sites.some((site) => distanceSquared(site.at, to) <= site.radius)) continue
      ;(economy.intentLines ??= []).push({
        from,
        to,
        ...(order.kind === 'move' ? {} : { attack: true as const }),
      })
    }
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
  for (const { shooter, target, weapon, structural, start } of links) {
    const from = contact(shooter)
    // The pointer is a live designation, not an old flare continuing
    // along a hidden order. Both contacts must be visible to this seat.
    if (rules.strategy?.weapons[weapon]?.effect === 'airstrike') {
      if (from?.combat && contact(target)?.combat)
        from.combat.designating = { target, weapon, start: start ?? 0 }
      continue
    }
    if (from?.combat && (structural ? contact(target)?.combat : contact(target)?.combat?.lifted))
      from.combat.tractor = { target, weapon, ...(start !== undefined ? { start } : {}) }
    else if (economy) {
      const a = byId(s.entities, shooter)?.parts.position,
        victim = byId(s.entities, target),
        b = victim && (structural ? center(rules, victim) : position(victim))
      if (!a || !b) continue
      const n = Math.max(1, Math.abs(b.x - a.x), Math.abs(b.y - a.y))
      const temporal = rules.strategy?.weapons[weapon]?.effect === 'erase'
      let segment: { a: Point; b: Point; temporal?: true } | undefined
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
          segment = { a: p, b: p, ...(temporal ? { temporal: true as const } : {}) }
          ;(economy.beams ??= []).push(segment)
        } else segment.b = p
      }
    }
  }
  function witness(row: Row): WitnessedUnit {
    const m = row.combat!,
      next = m.rest ?? m.moving
    return {
      id: row.id,
      unit: row.type,
      owner: row.owner,
      facing: row.combat!.facing,
      ...(row.combat!.deployed ? { deployed: true as const } : {}),
      subcell: row.combat!.subcell,
      ...(m.offset
        ? { displacement: { ...m.offset } }
        : next
          ? { offset: { to: { ...next }, travel: m.travel } }
          : {}),
      ...(m.altitude !== undefined ? { altitude: m.altitude } : {}),
      ...(m.bank ? { bank: m.bank } : {}),
      ...(m.hull !== undefined && rules.strategy?.products[row.type]?.fixedWing ? { hull: m.hull } : {}),
      airborne:
        !!row.combat?.landing ||
        !!row.combat?.lifted ||
        (rules.units[row.type]!.movement === 'air' && !row.combat!.parked),
    }
  }
  for (const { type, data, witnesses } of frame?.events ?? []) {
    // Each bubble may be observed independently. Reveal only its own
    // position in visible water, even when the firing unit is hidden.
    if (type === 'water:bubble' && economy) {
      const { x, y, waterX, waterY } = data
      if (
        typeof x === 'number' &&
        typeof y === 'number' &&
        typeof waterX === 'number' &&
        typeof waterY === 'number' &&
        x >= 0 &&
        x < width &&
        y >= 0 &&
        y < rules.map.height &&
        seen(y * width + x)
      )
        events.push({
          type: 'battle:notice',
          kind: type,
          owner: 0,
          unit: '',
          amount: 0,
          x,
          y,
          bubble: { x: waterX, y: waterY },
        })
      continue
    }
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
      if (data.tracking !== true && seen(y * width + x)) {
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
    if (
      type === 'production:delivered' &&
      economy &&
      typeof data.unit === 'string' &&
      rules.units[data.unit]?.tags.includes('global-creation')
    ) {
      // Announce the unit without revealing the factory, house or spawn cell.
      events.push({
        type: 'battle:notice',
        kind: 'unit:announced',
        unit: data.unit,
        owner: 0,
        x: 0,
        y: 0,
        amount: 0,
      })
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
      // MakeupKit has RevealOnFire=no. Even permanent map exploration
      // must not disclose this private action through a sound or tracer.
      if (
        type === 'weapon:fired' &&
        typeof data.weapon === 'string' &&
        rules.strategy?.weapons[data.weapon]?.effect === 'disguise' &&
        data.owner !== player
      )
        continue
      const { x, y } = data
      // Effects usually need a witness at the target. A hit on an ally
      // also belongs to the team, even if it kills the last spotter in fog.
      const defended =
        type === 'unit:damaged' &&
        typeof data.owner === 'number' &&
        data.owner > 0 &&
        (overview || allied(rules, player, data.owner))
      if (
        typeof x === 'number' &&
        typeof y === 'number' &&
        (defended || witnesses?.includes(player) || (persistent && seen(y * width + x)))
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
                ...(typeof data.altitude === 'number' ? { altitude: data.altitude } : {}),
                ...(typeof data.debrisSeed === 'number' ? { debrisSeed: data.debrisSeed } : {}),
                ...(typeof data.sinkTicks === 'number' ? { sinkTicks: data.sinkTicks } : {}),
                ...(typeof data.crashDuration === 'number'
                  ? {
                      ...(typeof data.crashOffsetX === 'number' && typeof data.crashOffsetY === 'number'
                        ? { displacement: { x: data.crashOffsetX, y: data.crashOffsetY } }
                        : {}),
                      crash: {
                        ...(typeof data.crashEndX === 'number' && typeof data.crashEndY === 'number'
                          ? { endOffset: { x: data.crashEndX, y: data.crashEndY } }
                          : {}),
                        ...(typeof data.crashTurn === 'number' &&
                        typeof data.crashBearing === 'number' &&
                        typeof data.crashSpeed === 'number' &&
                        typeof data.crashStep === 'number'
                          ? {
                              drift: {
                                remaining: data.crashTurn,
                                bearing: data.crashBearing,
                                speed: data.crashSpeed,
                                step: data.crashStep,
                              },
                            }
                          : {}),
                        x: Number(data.crashX),
                        y: Number(data.crashY),
                        duration: data.crashDuration,
                        ...(typeof data.crashHeight === 'number' ? { height: data.crashHeight } : {}),
                      },
                    }
                  : {}),
                airborne: rules.units[unit]!.movement === 'air' && !data.parked,
              }
            : undefined
        const known =
          victim &&
          (defended ||
            victim.owner === player ||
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
        const attacker =
          defended && typeof data.source === 'number' && data.source > 0
            ? byId(s.entities, data.source)
            : undefined
        const attack =
          defended &&
          known &&
          Number(data.amount) > 0 &&
          data.source !== data.entity &&
          (Number(data.source) > 0 || typeof data.weapon === 'string') &&
          (!attacker?.owner || !allied(rules, victim.owner, attacker.owner))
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
          ...(attack ? { underAttack: true } : {}),
          ...(weapon ? { weapon } : {}),
          ...(type === 'weapon:impact' &&
          typeof data.blastX === 'number' &&
          typeof data.blastY === 'number'
            ? { blastX: data.blastX, blastY: data.blastY }
            : {}),
          ...(type === 'weapon:impact' && data.air === true ? { air: true } : {}),
          ...(type === 'weapon:impact' && typeof data.blastZ === 'number' ? { blastZ: data.blastZ } : {}),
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
                ...(actor.combat?.turretFacing !== undefined
                  ? { turretFacing: actor.combat.turretFacing }
                  : {}),
                ...(actor.combat?.exposedVehicle ? { bunkerVehicle: actor.combat.exposedVehicle } : {}),
                ...(data.tracking === true ? { tracking: true as const } : {}),
                ...(data.supportBeam === true ? { supportBeam: true as const } : {}),
                ...(typeof data.prismCount === 'number' ? { prismCount: data.prismCount } : {}),
                ...(typeof data.secondBarrel === 'boolean' ? { secondBarrel: data.secondBarrel } : {}),
                ...(typeof data.window === 'number' && data.window >= 0 ? { window: data.window } : {}),
                ...(typeof data.seat === 'number' &&
                data.seat >= 0 &&
                rules.units[actor.type]!.tags.includes('open')
                  ? {
                      port: data.seat,
                      portFacing:
                        actor.combat?.hull === undefined ? actor.combat!.facing : actor.combat.hull / 32,
                    }
                  : {}),
                ...(typeof data.dropX === 'number' &&
                typeof data.dropY === 'number' &&
                typeof data.dropHeight === 'number'
                  ? { dropX: data.dropX, dropY: data.dropY, dropHeight: data.dropHeight }
                  : {}),
                ...(typeof data.arcHeight === 'number' ? { arcHeight: data.arcHeight } : {}),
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
          'production:primary',
          'ability:origin',
          'unit:recycled',
          'production:delivered',
          'building:entered',
          'building:repaired',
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
          'crate:collected',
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
        ...(type === 'crate:collected' && typeof data.rewardUnit === 'string'
          ? { rewardUnit: data.rewardUnit }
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
  const seekers: NonNullable<Info['seekers']> = []
  if (economy)
    for (const shot of s.globals.shots) {
      const p = shot.pursuit
      if (!p?.velocity || (!overview && !contact(shot.source) && shot.owner !== player)) continue
      const x = Math.round(p.x / 256),
        y = Math.round(p.y / 256)
      if (x < 0 || y < 0 || x >= width || y >= rules.map.height || !seen(y * width + x)) continue
      // Hide hostile guidance as soon as the target disappears from a
      // seat's contacts. No predicted destination, owner of the target or
      // off-screen flight plan is copied into the public view.
      if (!overview && !contact(shot.target) && shot.owner !== player) continue
      seekers.push({
        x: p.x,
        y: p.y,
        z: p.z,
        vx: p.velocity.x,
        vy: p.velocity.y,
        vz: p.velocity.z,
        owner: shot.owner,
        weapon: shot.weapon,
        age: p.age,
      })
    }
  for (const row of pending) sealRow(row)
  return {
    view: {
      nextTick: s.nextTick,
      rows,
      info: {
        player,
        ...(economy ? { economy } : {}),
        ...(seekers.length ? { seekers } : {}),
        scores: { ...s.globals.scores },
        visible,
        outcome: s.outcome ? structuredClone(s.outcome) : null,
      },
    },
    events,
  }
}
