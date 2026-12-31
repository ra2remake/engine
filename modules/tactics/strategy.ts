import type { Experience } from './veterancy.js'
import type { PlanStep, UnitPlan } from './plan.js'
import type { Fighter } from './fighter.js'
import type { Flyby } from './flyby.js'
import type { Turn } from './angles.js'
import type { Point, Spool } from './model.js'

export const lanes = ['structure', 'defense', 'infantry', 'vehicle', 'naval', 'aircraft'] as const
export type Lane = (typeof lanes)[number]
export const productionBatchLimit = 100
export function queueLimit(lane: Lane) {
  return lane === 'structure' || lane === 'defense' ? 1 : 999
}
export type Group = Lane | 'civilian'
// Ships use the vehicle multiplier. Jet aircraft use the aircraft multiplier.
export const priceGroups = ['infantry', 'vehicle', 'aircraft', 'structure', 'defense'] as const
export type PriceGroups = Record<(typeof priceGroups)[number], number>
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
// Stable field:crate IDs, also used by map-level Powerups overrides.
export const powerups = [
  'armor',
  'firepower',
  'healbase',
  'money',
  'reveal',
  'speed',
  'veteran',
  'unit',
  'invulnerability',
  'ionstorm',
  'gas',
  'tiberium',
  'pod',
  'cloak',
  'darkness',
  'explosion',
  'icbm',
  'napalm',
  'squad',
] as const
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
  /** Frames in the building's make sequence, excluding shadows. */
  makeFrames?: number
  sellDelay?: number
  /** Active departure animation, in ticks. */
  gateTime?: number
  /** Airfield parking cells relative to the rear corner. */
  pads?: Point[]
  /** Ship mass and ShipSinkingWeight use thousandths. */
  weight?: number
  crewed?: boolean
  suppressionThreshold?: number
  /** Optional acquisition limits in cells. VirtualScanner never fires. */
  guardRange?: number
  /** Ordered action weapon, never offered to Guard or to passengers. */
  kit?: string
  /** The infantry sequence must permit Down before taking cover. */
  crawls?: true
  fearless?: true
  fraidyCat?: true
  proneWindup?: number
  secondaryProneWindup?: number
  scannerRange?: number
  bunkerable?: boolean
  hasStupidGuardMode?: boolean
  preventAttackMove?: boolean
  hoverAttack?: boolean
  /** Optional dedicated unloading cell. */
  unload?: Point
  /** Stationary delay before blending into the terrain. */
  camouflageDelay?: number
  /** Chassis rotation per tick, in 1/256 turns. */
  turnRate?: number
  /** Effective jumpjet values, after the native case-sensitive INI lookup. */
  jumpjet?: {
    height: number
    climb: number
    crash?: number
    crashable?: boolean
    acceleration: number
    turnRate: number
    balloon: boolean
  }
  /** Fixed wing planes with the Fly locomotor. */
  fixedWing?: boolean
  flightTurnRate?: number
  rollAngle?: number
  /** Native drive track entries per cell, and throttle gain in thousandths. */
  driveSteps?: number
  acceleration?: number
  /** Forward, lateral and vertical offsets of an arcing gun in leptons. */
  muzzle?: { forward: number; lateral: number; height: number }
  /** Building turret art offsets, in original isometric pixels. */
  turretAnimX?: number
  turretAnimY?: number
  turretRate?: number
  airWing?: { type: string; size: number; rebuild: number; spacing?: number; weapon?: string }
  strikeTeam?: StrikeTeam
  landTarget: (typeof landTargets)[number]
  waterTarget: (typeof waterTargets)[number]
  sensors: number
  cloakingSpeed?: number
  detectDisguiseRange?: number
  psychicDetectionRadius?: number
  cloakRadiusInCells?: number
  group: Group
  width: number
  height: number
  /** Art Height, in roof levels above the foundation. */
  roofHeight?: number
  /** First driveable row along the local X axis. The entire foundation still reserves building space. */
  solidRows: number
  /** Factory doorway offset and outward step in map cells. */
  exit: { x: number; y: number; dx: number; dy: number; offset?: Point } | null
  faction: string
  countries: string[]
  veteranCountries?: string[]
  excluded: string[]
  producers: Lane[]
  requires: string[][]
  bypass: string[]
  provides: string[]
  costBonus?: PriceGroups
  tech: number
  limit: number
  time: number
  factoryTiming?: import('./timing.js').FactoryTiming
  power: number
  powered: boolean
  gapRadius: number
  explodes?: boolean
  noRubbleArt?: boolean
  minDebris?: number
  maxDebris?: number
  tireLimit?: number
  debrisAnims?: string[]
  explosions?: string[]
  deathWeapon: string
  deathPercent: number
  dropType?: string
  dropCount: number
  anchor: boolean
  wallRange: number
  /** Overlay damage stages, including the intact stage. */
  wallLevels?: number
  adjacent: number
  marine: boolean
  capturable: boolean
  needsEngineer?: boolean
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
  slaveReload?: number
  harvestRate?: number
  deployFacing?: number
  regen: number
  storage: number
  occupants: number
  size: number
  loadLimit: number
  passengerMode: number
  /** OpenTransportWeapon fixes the slot independently of DeployFire. */
  openTransportWeapon?: number
  passengerWeapons: string[]
  extraPower: number
  demolition: string
  /** Identical native superweapon types share one house timer. */
  abilityKey?: string
  abilityPowered?: boolean
  planningSide?: number
  special: Special | ''
  payload: string
  charge: number
  range: number
  secondary: string
  antiAir: string[]
  /** Original RA2 stores the two occupation guns on the building. */
  occupySlot?: number
  occupy: string
  alternate: string
  ammo: number
  deployFireDelay?: number
  /** Ground siege animation, including its two endpoint poses. */
  deployment?: { frames: number; hold: number; turnRate: number }
  fireRatePercent?: number
  distributedFire?: boolean
  radialFireSegments?: number
  vhpScan?: 'none' | 'normal' | 'strong'
  /** Number of ticks between checks of a defense's firing mission. */
  fireCheckInterval?: number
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
  'disguise',
  'drone-repair',
  'depth-charge',
] as const
export type Effect = (typeof effects)[number]
export const defaultBurstDelay = 3

// Measure from the first shot of a salvo to the first of the next.
// The fire-rate modifier changes only the reload after the last round.
export function firingCycle(
  reload: number,
  windup: number,
  weapon: Pick<Armament, 'burst' | 'delay' | 'windup' | 'spawnRecovery'>,
  percent?: number,
  checkInterval = 1,
) {
  const fixed = (weapon.windup ?? windup) + (weapon.burst - 1) * weapon.delay
  reload = Math.max(reload, weapon.spawnRecovery ?? 0)
  const cooldown = Math.max(1, percent ? Math.round(((reload + fixed) * 100) / percent) - fixed : reload)
  // The first check happens on the following frame. Defenses that
  // evaluate on alternate frames consequently have odd-length periods.
  const wind = weapon.windup ?? windup
  const period = fireCheck(wind + cooldown, checkInterval)
  return {
    cooldown: period - wind,
    period: period + (weapon.burst - 1) * fireCheck(weapon.delay, checkInterval),
  }
}

export function fireCheck(frames: number, interval = 1) {
  return 1 + Math.ceil((frames - 1) / interval) * interval
}

export interface Armament {
  /** Suicide activates the shooter's death weapon at its own location. */
  suicide?: boolean
  culling?: true
  centered?: boolean
  fireInTransport?: false
  electricAssault?: true
  cellRangefinding?: boolean
  proneDamage?: number
  omniFire?: boolean
  decloakToFire?: boolean
  arcing?: boolean
  subjectToCliffs?: boolean
  subjectToElevation?: boolean
  subjectToWalls?: boolean
  /** Downward acceleration of a visible, vertically released bomb. */
  vertical?: number
  flakScatter?: boolean
  inaccurate?: boolean
  diskCharge?: number
  guidance?: {
    acceleration: number
    turnRate: number
    arm: number
    level: boolean
    courseLock?: number
    trailerFrames?: number
    trailerInterval?: number
  }
  muzzleFrames?: number
  impactFrames?: number
  missile?: string
  /** Minimum recovery of a spawned missile plus its next launch slot. */
  spawnRecovery?: number
  windup?: number
  flight?: import('./trajectory.js').RocketFlight
  detonation?: string
  shrapnel?: { weapon: string; count: number }
  /** RadLevel creates a site independently of the warhead's Radiation flag. */
  radiation: number
  radiationWarhead?: true
  deployFrames?: number
  affectsAllies: boolean
  dislodge?: boolean
  /** Per-cell damage while a sonic wave covers its path. */
  ambient?: number
  singleBlast?: boolean
  effect: Effect
  breach: boolean
  air: boolean
  ground: boolean
  burst: number
  /** A strafing wing fires this many salvos per unit of ammunition. */
  strafeSalvos?: number
  delay: number
  homing: boolean
  minimum: number
}
export interface Side {
  countries: string[]
  mcv: string
  infantry: string
  crew?: string
  technician?: string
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
  soloCrateMoney?: number
  crateRadius?: number
  crateArmor?: number
  crateFirepower?: number
  crateSpeed?: number
  crateLimit?: number
  crateMinimum?: number
  missileRotVariation?: number
  cloakDelay?: number
  cloakingStages?: number
  crateWeights: number[]
  debris?: {
    metallic: string[]
    pieces: Record<
      string,
      { speed: number; lift: number; maxLift: number; weapon?: string; trail?: string; spacing?: number }
    >
  }
  defaultDeathWeapon?: string
  maxDamage?: number
  crashPercent: number
  currentStrengthDamage?: boolean
  bridgeStrength: number
  chronoTrigger: boolean
  chronoDelayPercent?: number
  chronoDistance: number
  chronoThreshold: number
  chronoMinimum: number
  stormDelay: number
  stormDuration: number
  stormWindup: number
  mutationFrames?: number
  controlDelay?: number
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
  /** Opt-in Westwood mission timers. Legacy rules omit the entire block. */
  timing?: {
    tiberiumShortScan?: number
    tiberiumLongScan?: number
    slaveMiner?: {
      shortScan: number
      longScan: number
      slaveScan: number
      scanCorrection: number
      kickFrameDelay: number
      managerRate: number
      transformDelay: number
    }
    mineChance: number
    mineYield: number
    dockRequestDelay: number
    dockDelay: number
    chronoDockDelay: number
    departureDelay: number
    oreSpeed: Record<string, number>
    driveThreshold: number
    diagonalSteps?: number
    diagonalThreshold: number
    brakingDistance: number
    deceleration: number
    minimumThrottle: number
    gravity: number
    /** Temporary Jumpjet locomotor used by the magnetron. */
    magnetic?: {
      speed: number
      turnRate: number
      climb: number
      height: number
      acceleration: number
      wobbles: number
      deviation: number
    }
    flightLevel?: number
    paradropRadius?: number
    parachuteMaxFallRate?: number
    ballisticScatter?: number
    guardRate?: number
    attackMissionRate?: number
    moveMissionRate?: number
    unloadMissionRate?: number
    guardMissionRate?: number
    areaGuardRate?: number
    guardAARate?: number
    hover?: { height: number; bob: number; damping: number; acceleration: number; brake: number }
  }
  shipSinkingWeight?: number
  conditionRed?: number
  conditionYellow?: number
  refund: number
  repairStep: number
  repairDelay: number
  repairRate: number
  unitRepairStep: number
  unitRepairDelay: number
  unitRepairCost: number
  infantryRepairStep?: number
  infantryRepairDelay?: number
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
  prismDuration?: number
  multipleFactory: number
  lowPowerMin: number
  lowPowerMax: number
  crewEscape?: number
  veteranRatio: number
  veteranSpeed: number
  veteranDamage: number
  veteranArmor: number
  veteranRof: number
  purifierBonus: number
  industrialCost: number
  drainDelay: number
  drainAmount: number
  c4Delay?: number
  bombDelay: number
  bombDamage: number
  sellSurvivor: boolean
}
export function partners(teams: Readonly<Record<number, number>> | undefined, a: number, b: number) {
  return a === b || (!!teams?.[a] && teams[a] === teams[b])
}
export interface MatchOptions {
  front?: import('./front-rules.js').Front
  practice?: true
  teams: Record<number, number>
  crates: boolean
  cratePlayers?: number
  computerPlayers?: number[]
  campaignSight?: boolean
  flightEdge?: Point & { length: number }
  truckCrate?: boolean
  trainCrate?: boolean
  soloCrates?: boolean
  crateHouses?: string[]
  obstacles: Record<number, string>
  brokenBridges?: number[]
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
  h: { spyTech: readonly string[]; country?: string },
  product: Pick<Product, 'trainable' | 'group'> & { veteranCountries?: readonly string[] },
) {
  return (
    product.trainable &&
    (h.spyTech.includes('veteran-' + product.group) ||
      !!(h.country && product.veteranCountries?.includes(h.country)))
  )
}
export interface BuildJob {
  type: string
  paid: number
  cost: number
  work: number
  stageTicks?: number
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
export interface DetectorState {
  sites: (Point & { id: number; owner: number; type: string })[]
  marks: (Point & { owner: number; radius: number; disguise: boolean; count: number })[]
}

// CHRONOFD and CHRONOTG have 17 frames at Rate=300 (3 ticks/frame).
export const chronoTransferTicks = 51
export const specialLightTicks = (delay = 36) => 2 * (delay + 24)
export interface Economy {
  dominatorUntil?: number
  detectors?: DetectorState
  mutations?: (Point & { owner: number; subcell: number; at: number })[]
  flashes?: (Point & { owner: number; width: number; height: number; until: number })[]
  exploration?: Record<number, number[]>
  rubble?: Record<number, Point & { type: string }>
  crates: Record<number, Point & { reward: number; expires?: number }>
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
  /** Scheduled animation completions, keyed by mine cell. */
  mineDue?: Record<number, number>
  strikes: {
    at: number
    owner: number
    ability: Special
    payload?: string
    travelers?: number[]
    clouds?: { x: number; y: number; at: number }[]
    target: Point
    source: number
    origin: Point
    range: number
    dropCount: number
  }[]
}
export type Mission =
  | { kind: 'unload'; target: null }
  | { kind: 'exit'; target: Point; rally: Point | null }
  | {
      kind: 'gather'
      target: Point | null
      returning: boolean
      depot?: number
      deployAt?: number
      digAt?: number
      phase?: 'loading' | 'finishing' | 'docking' | 'unloading'
    }
  | {
      kind: 'enter'
      target: number
      waitingFor?: number
      enterAt?: number
      step?: Point & { start: number }
    }
  | { kind: 'kit'; target: number; fireAt?: number }
  | { kind: 'escort'; target: number }
  | { kind: 'advance'; target: Point }
  | { kind: 'rearm'; target: number }
  | { kind: 'service'; target: number }
export interface Passenger extends Experience {
  /** Open-topped transports keep each rider's own trigger and reload timer. */
  gun?: {
    captive?: number
    scanAt?: number
    readyAt: number
    fireAt: number | null
    lastTarget: number
    burst: number
    heat: number
    spool?: Spool
  }
  charge?: { bomb: NonNullable<Service['bomb']>; boarded: number }
  resume?: PlanStep
  disguise?: { type: string; owner: number }
  type: string
  hp: number
  owner: number
}
export interface Service extends Experience {
  /** Weapons and cash production on tech sites activate on capture. */
  commissioned?: true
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
  /** A working mine stays a building until its folding animation ends. */
  minePackingAt?: number
  mineRestUntil?: number
  mineExiting?: true
  crewCount?: number
  replacements?: number[]
  designation?: { target: number; start?: number; finished?: number }
  sortie?: {
    course?: Flyby
    caller?: number
    approach?: { heading: number; start: number }
    range: number
    until: number
    target: Point
    exit: Point
    returning?: boolean
  }
  // false pins an explicit map Guard until another command replaces it.
  guard?: boolean
  retaliation?: number
  neutral?: string
  halt?: { from: Point; to: Point; credit: number }
  flightHeading?: number
  /** Next position in the half-circle of launch directions. */
  radialSegment?: number
  turret?: { bearing: number; step: number; until: number }
  lastTurretShot?: number
  /** Height in leptons, horizontal speed in hundredths of a lepton. */
  flight?: {
    height: number
    speed: number
    launch: number
    departing?: true
    /** Offset in the reserved cell at takeoff or the end of a roof approach. */
    origin?: Point
    fighter?: Fighter
    // The saved disc course also guides bombers over a building's centre.
    disc?: Turn & { x: number; y: number; target: number; arrived: boolean }
    steering?: Turn & { leg: number; slot: number; x: number; y: number }
  }
  /** Hovercraft throttle is an exact fraction of acceleration * brake. */
  /** Naval centre in leptons before this tick's locomotor update. */
  waterOrigin?: Point
  hoverThrottle?: number
  plan?: UnitPlan
  mission: Mission | null
  workAt: number
  rally: Point | null
  repairing: boolean
  repairSuppressed?: true
  buildUntil?: number
  sale?: { start: number; amount: number }
  yielding?: true
  gate?: { start: number; end: number; air: boolean }
  pad?: number
  /** Next service pulse for all attached aircraft, on the airfield itself. */
  servicePulse?: number
  takeoff?: { start: number; climb: number; end: number }
  coverAt?: number
  disguise?: { type: string; owner: number }
  hull?: number
  /** A naval launcher finishing a turn ordered before the attack. */
  bow?: number
  hover?: {
    height: number
    prior?: number
    velocity: number
    steering?: Turn & { leg: number; drift: number }
  }
  cargo: number
  cargoValue: number
  /** Gem bales occupy the same hold but are paid after the last ore bale. */
  gemCargo?: number
  partialLoad?: number
  creditRemainder?: number
  origin?: 'survivor' | 'airdrop'
  deckPhase?: number
  deckReady?: number
  hangar?: ({ plane: number; readyAt: number; hp: number; rearming?: true } & Experience)[]
  wing?: {
    carrier: number
    slot: number
    returning?: true
    course?: import('./wing-flight.js').DeckCourse
  }
  ammo: number
  bunker?: import('./bunker.js').BunkerEntry
  passengers: Passenger[]
  charge: number
  shieldUntil: number
  forceShield?: boolean
  disabledUntil: number
  gunner?: number
  burst: number
  /** Lenses reserved for the next shot. Helpers keep a separate timer
   * even after a later Guard scan finds an enemy. */
  prismHelpers?: number[]
  assisting?: Point & { leader: number; at: number }
  structuralBeam?: { weapon: string; start: number }
  chargeTarget?: number
  lastTarget: number
  estimatedHp?: number
  scanAfter: number
  demolitionReadyAt?: number
  facing: number
  parked: boolean
  sleeping?: true
  ascendAt?: number
  guardAt?: number
  deployment?: { start: number; ready: number; reverse: boolean; from?: number }
  deployed: boolean
  grant: string
  infected: {
    hp?: number
    xp?: number
    suppressedUntil?: number
    culling?: true
    readyAt?: number
    interval?: number
    type: string
    owner: number
    next: number
    attack: number
    source: number
  } | null
  c4?: { source: number; owner: number; weapon: string; due: number }
  bomb: { source: number; due: number; weapon?: string; owner?: number } | null
  siphon?: { source: number; until: number; next: number; weapon: string }
  chaosUntil: number
  lift?: {
    source: number
    focus?: number
    weapon: string
    origin: Point
    end: Point
    start: number
    step: number
    course?: {
      x: number
      y: number
      bearing: number
      remaining: number
      step: number
      aim: Point
      height: number
      speed: number
      wobble: number
      fall: number
      released?: number
    }
  }
  frozenUntil: number
  /** Remaining temporal work and the active emitters on this victim. */
  erase: number
  erasers?: { source: number; weapon: string; seat?: number }[]
  lastHit: number
  fear?: { until: number; down?: number; up?: number; away?: Point }
  attacker?: number
  surfacedUntil?: number
  revealedAt?: number
  recloakAt?: number
  subcell: number
  walk?: import('./walking.js').Walk
  leap?: { start: number; due: number; from: Point; to: Point }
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
  throttle?: number
  /** Signed track steps remaining at a cell center, including after a stop. */
  driveCarry?: number
  /** Adjacent sections of a continuous 45 degree vehicle track. */
  driveTurn?: { from: number; to: number; second: boolean }
  attackBoost: number
  cloak: boolean
}
export function initialService(product: Pick<Product, 'ammo'>, initialized = false): Service {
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
    // Only a newly commissioned factory grants a free unit. Scenario
    // structures and previously placed refineries start commissioned.
    initialized,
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
