import type { PlanStep, UnitPlan } from './plan.js'
import type { Point } from './model.js'

export const lanes = ['structure', 'defense', 'infantry', 'vehicle', 'naval', 'aircraft'] as const
export type Lane = (typeof lanes)[number]
export type Group = Lane | 'civilian'
export const specials = [
  'strike',
  'shield',
  'force',
  'storm',
  'control',
  'teleport',
  'mutate',
  'airdrop',
  'scan',
] as const
export type Special = (typeof specials)[number]
export type Resource = 'ore' | 'gem'
export interface Field extends Point {
  kind: Resource
  amount: number
}
export const landTargets = ['both', 'never', 'secondary'] as const
export const waterTargets = [
  'surface',
  'depth-secondary',
  'submerged',
  'organic-secondary',
  'hull-secondary',
  'both',
  'never',
  'primary',
] as const
export interface StrikeTeam {
  aircraft?: string
  weapon: string
  planes: number
  elitePlanes: number
  recharge: number
  eliteRecharge: number
  arrival: number
  spacing: number
}
export interface Product {
  /** Delay from placement to commissioning, in simulation ticks. */
  buildup?: number
  /** Active departure animation, in ticks. */
  gateTime?: number
  /** Airfield parking cells relative to the rear corner. */
  pads?: Point[]
  crewed?: boolean
  /** Optional dedicated unloading cell. */
  unload?: Point
  /** Stationary delay before blending into the terrain. */
  camouflageDelay?: number
  /** Chassis rotation per tick, in 1/256 turns. */
  turnRate?: number
  airWing?: { type: string; size: number; rebuild: number; weapon?: string }
  strikeTeam?: StrikeTeam
  landTarget: (typeof landTargets)[number]
  waterTarget: (typeof waterTargets)[number]
  sensors: number
  group: Group
  width: number
  height: number
  /** First driveable row along the local X axis. The entire foundation still reserves building space. */
  solidRows: number
  /** Factory doorway offset and outward step in map cells. */
  exit: { x: number; y: number; dx: number; dy: number } | null
  faction: string
  countries: string[]
  excluded: string[]
  producers: Lane[]
  requires: string[][]
  bypass: string[]
  provides: string[]
  tech: number
  limit: number
  time: number
  power: number
  powered: boolean
  gapRadius: number
  deathWeapon: string
  deathPercent: number
  dropCount: number
  anchor: boolean
  wallRange: number
  adjacent: number
  marine: boolean
  capturable: boolean
  repairable: boolean
  sellable: boolean
  deploy: string
  bonus: string
  recycleValue?: number
  income: number
  initial: number
  incomeDelay: number
  worker: string
  workers: number
  harvestRate?: number
  regen: number
  storage: number
  occupants: number
  size: number
  loadLimit: number
  passengerMode: number
  passengerWeapons: string[]
  extraPower: number
  demolition: string
  special: Special | ''
  payload: string
  charge: number
  range: number
  secondary: string
  antiAir: string[]
  occupy: string
  alternate: string
  ammo: number
  deployFireDelay?: number
  fireRatePercent?: number
  flightLevel?: number
  reload: number
  trainable: boolean
  veteranAbilities: string[]
  eliteAbilities: string[]
  elite: string
  eliteSecondary: string
  eliteOccupy: string
  eliteStages: string[]
  eliteAntiAir: string[]
  elitePassengerWeapons: string[]
  /** Optional map-specific selection of a secret lab outcome. */
  grants: string[]
}
export const effects = [
  'damage',
  'infest',
  'erase',
  'tractor',
  'drain',
  'radiation',
  'pulse',
  'chaos',
  'bomb',
  'prism',
  'airstrike',
  'bite',
  'flame',
  'psi-building',
  'squid',
  'virus',
  'disarm',
  'drone-repair',
  'depth-charge',
] as const
export type Effect = (typeof effects)[number]
// Measure from the first shot of a salvo to the first of the next.
// The fire-rate modifier changes only the reload after the last round.
export function firingCycle(
  reload: number,
  windup: number,
  weapon: Pick<Armament, 'burst' | 'delay' | 'windup'>,
  percent?: number,
) {
  const fixed = (weapon.windup ?? windup) + (weapon.burst - 1) * weapon.delay
  const cooldown = Math.max(1, percent ? Math.round(((reload + fixed) * 100) / percent) - fixed : reload)
  return { cooldown, period: fixed + cooldown }
}

export interface Armament {
  missile?: string
  windup?: number
  flight?: import('./trajectory.js').RocketFlight
  detonation?: string
  shrapnel?: { weapon: string; count: number }
  radiation: number
  affectsAllies: boolean
  dislodge?: boolean
  singleBlast?: boolean
  effect: Effect
  breach: boolean
  air: boolean
  ground: boolean
  burst: number
  delay: number
  homing: boolean
  minimum: number
}
export interface Side {
  countries: string[]
  mcv: string
  infantry: string
  crew?: string
  engineer?: string
  survivorDivisor?: number
  disguise?: string
  drop: string
  dropCount: number
}
export interface Strategy {
  products: Record<string, Product>
  weapons: Record<string, Armament>
  sides: Record<string, Side>
  crateDelay: number
  crateMoney: number
  crateWeights: number[]
  crashPercent: number
  bridgeStrength: number
  chronoTrigger: boolean
  chronoDelayPercent?: number
  chronoDistance: number
  chronoThreshold: number
  chronoMinimum: number
  stormDelay: number
  stormDuration: number
  stormWindup: number
  stormHit: number
  stormScatter: number
  stormRadius: number
  stormSeparation: number
  radiationDelay: number
  radiationStep: number
  radiationScale: number
  radiationLimit: number
  radiationDamage: number
  radiationVerses: Record<string, number>
  shieldDuration: number
  forceDuration: number
  forceBlackout: number
  spyBlackout: number
  multiEngineer?: boolean
  spySteal: number
  depositUnitsPerLoad?: number
  airdropSpeedPercent?: number
  oreValue: number
  gemValue: number
  capacity: number
  growth: number
  spread: number
  neutralPolicies: Record<string, string>
  playersAttackNeutral: boolean
  nukeDelay: number
  mineDelay: number
  loadDelay: number
  unloadDelay: number
  refund: number
  repairStep: number
  repairDelay: number
  repairRate: number
  unitRepairStep: number
  unitRepairDelay: number
  unitRepairCost: number
  hospitalDelay: number
  hospitalHeal: number
  workshopDelay: number
  workshopHeal: number
  selfHealDelay: number
  selfHealAmount: number
  occupyDamage: number
  occupyRof: number
  occupyRange: number
  bunkerDamage: number
  bunkerRof: number
  bunkerRange: number
  openDamage: number
  openRange: number
  prismDelay: number
  prismSupport: number
  prismMax: number
  multipleFactory: number
  lowPowerMin: number
  lowPowerMax: number
  veteranRatio: number
  veteranSpeed: number
  veteranDamage: number
  veteranArmor: number
  veteranRof: number
  purifierBonus: number
  industrialCost: number
  drainDelay: number
  drainAmount: number
  bombDelay: number
  bombDamage: number
  sellSurvivor: boolean
}
export function partners(teams: Readonly<Record<number, number>> | undefined, a: number, b: number) {
  return a === b || (!!teams?.[a] && teams[a] === teams[b])
}
export interface MatchOptions {
  practice?: true
  teams: Record<number, number>
  crates: boolean
  obstacles: Record<number, string>
  underDeck?: Record<number, string>
  bridgeScale?: Point
  bridges: Record<number, import('./bridges.js').Span>
  factions: Record<number, string>
  countries: Record<number, string>
  starts: Point[]
  fields: Field[]
  mines: Point[]
  credits: number
  tech: number
  fogOfWar?: boolean
  explored?: boolean
  neutralPolicies?: Record<string, string>
  playersAttackNeutral?: boolean
  alwaysRadar?: boolean
  invincibleTech?: boolean
  allyBase?: boolean
  multiEngineer?: boolean
  solidBridges?: boolean
  crateRate?: number
  autoRepair?: boolean
  redeploy?: boolean
  shortGame: boolean
  grow: boolean
  superweapons: boolean
}
export function startsVeteran(
  h: { spyTech: readonly string[] },
  product: Pick<Product, 'trainable' | 'group'>,
) {
  return product.trainable && h.spyTech.includes('veteran-' + product.group)
}
export interface BuildJob {
  type: string
  paid: number
  cost: number
  work: number
  paused: boolean
  stuck: boolean
  offline?: true
}
export interface House {
  credits: number
  faction: string
  country: string
  queues: Record<Lane, BuildJob[]>
  primary?: Partial<Record<Lane, number>>
  eliminated: boolean
  blackout: number
  spyTech: string[]
  harvested: number
  oreRemainder?: number
  passiveIncome: number
  revealUntil: number
  shroudedAt?: number
  killed: number
  built: number
}
export interface Economy {
  flashes?: (Point & { owner: number; width: number; height: number; until: number })[]
  exploration?: Record<number, number[]>
  crates: Record<number, Point & { reward: number }>
  wallDamage: Record<number, number>
  crashes?: { at: Point; source: number; due: number; damage: number }[]
  bridgeDamage: Record<number, number>
  radiationNext?: number
  hazards: {
    at: Point
    until: number
    range: number
    damage: number
    source: number
    radiation?: { level: number; start: number; weapon: string }
  }[]
  scans: { owner: number; until: number; target: Point; range: number }[]
  houses: Record<number, House>
  deposits: Record<number, Field>
  strikes: {
    at: number
    owner: number
    ability: Special
    payload?: string
    clouds?: { x: number; y: number; at: number }[]
    target: Point
    source: number
    origin: Point
    range: number
    dropCount: number
  }[]
}
export type Mission =
  | { kind: 'exit'; target: Point; rally: Point | null }
  | { kind: 'gather'; target: Point | null; returning: boolean; depot?: number }
  | { kind: 'enter'; target: number }
  | { kind: 'escort'; target: number }
  | { kind: 'advance'; target: Point }
  | { kind: 'rearm'; target: number }
  | { kind: 'service'; target: number }
export interface Passenger {
  charge?: { bomb: NonNullable<Service['bomb']>; boarded: number }
  resume?: PlanStep
  disguise?: { type: string; owner: number }
  type: string
  hp: number
  xp: number
  owner: number
}
export interface Service {
  patrol?: {
    team: string
    origin: Point
    target: Point
    exit: boolean
    returning: boolean
    wait: number
    back: number
    resume: number
    panic: boolean
  }
  announced?: boolean
  healedAt?: number
  droppingUntil?: number
  oreTarget?: Point
  packingUntil?: number
  crewCount?: number
  replacements?: number[]
  sortie?: {
    caller?: number
    approach?: { heading: number; start: number }
    range: number
    until: number
    target: Point
    exit: Point
    returning?: boolean
  }
  guard?: true
  retaliation?: number
  neutral?: string
  halt?: { from: Point; to: Point; credit: number }
  flightHeading?: number
  plan?: UnitPlan
  mission: Mission | null
  workAt: number
  rally: Point | null
  repairing: boolean
  repairSuppressed?: true
  buildUntil?: number
  yielding?: true
  gate?: { start: number; end: number; air: boolean }
  pad?: number
  takeoff?: { start: number; climb: number; end: number }
  coverAt?: number
  disguise?: { type: string; owner: number }
  hull?: number
  cargo: number
  cargoValue: number
  partialLoad?: number
  creditRemainder?: number
  origin?: 'survivor' | 'airdrop'
  hangar?: { plane: number; readyAt: number; hp: number; xp: number }[]
  wing?: { carrier: number; slot: number; returning?: true }
  xp: number
  ammo: number
  passengers: Passenger[]
  charge: number
  shieldUntil: number
  forceShield?: boolean
  disabledUntil: number
  gunner?: number
  burst: number
  structuralBeam?: string
  lastTarget: number
  scanAfter: number
  facing: number
  parked: boolean
  deployed: boolean
  grant: string
  infected: {
    hp?: number
    xp?: number
    damaged?: boolean
    type: string
    owner: number
    next: number
    attack: number
    source: number
  } | null
  bomb: { source: number; due: number; weapon?: string; owner?: number } | null
  siphon?: { source: number; until: number; next: number; weapon: string }
  chaosUntil: number
  lift?: { source: number; weapon: string; origin: Point; end: Point; start: number; step: number }
  frozenUntil: number
  erase: number
  lastHit: number
  attacker?: number
  surfacedUntil?: number
  subcell: number
  blocked: number
  route: number[]
  goal: string
  retryAt: number
  factory: number
  paidAt: number
  initialized: boolean
  automatic: boolean
  cooldown: number
  radiateAt?: number
  avoid: number
  avoidUntil: number
  armorBoost: number
  speedBoost: number
  attackBoost: number
  cloak: boolean
}
export function initialService(product: Pick<Product, 'ammo'>): Service {
  return {
    armorBoost: 100,
    speedBoost: 100,
    attackBoost: 100,
    cloak: false,
    mission: null,
    workAt: 0,
    rally: null,
    repairing: false,
    cargo: 0,
    cargoValue: 0,
    xp: 0,
    ammo: product.ammo,
    parked: false,
    passengers: [],
    charge: 0,
    shieldUntil: 0,
    disabledUntil: 0,
    burst: 0,
    lastTarget: 0,
    scanAfter: 0,
    facing: 4,
    deployed: false,
    grant: '',
    blocked: 0,
    infected: null,
    bomb: null,
    chaosUntil: 0,
    frozenUntil: 0,
    erase: 0,
    lastHit: 0,
    subcell: 0,
    route: [],
    goal: '',
    retryAt: 0,
    factory: 0,
    paidAt: 0,
    initialized: false,
    automatic: false,
    cooldown: 0,
    avoid: -1,
    avoidUntil: 0,
  }
}
export function careProvider(d: Pick<Product, 'group'>, tags: readonly string[]) {
  if (d.group === 'infantry' || tags.includes('organic')) return 'hospital'
  if (['vehicle', 'naval', 'aircraft'].includes(d.group) && !tags.includes('airport-bound'))
    return 'workshop'
  return undefined
}
