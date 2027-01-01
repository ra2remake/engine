// Read-only tactics vocabulary and pure queries exposed to the renderer and
// decision makers. The session driver is responsible for command authority.
export type { Point, ReadRules, Rules } from './model.js'
export { CellMask } from './cell-mask.js'
export type { Row, Info, Signal, WitnessedUnit, Chart, ChartRow } from './observation.js'
export { debrisPlan, debrisHeight, wreckBlasts } from './debris.js'
export type { Debris } from './debris.js'
export { cosine, sine } from './angles.js'
export { startPull, advancePull } from './magnetic.js'
export { descentTicks, parachuteHeight } from './parachute.js'
export type { Lane } from './strategy.js'
export { stageDelay } from './timing.js'
export {
  specialLightTicks,
  chronoTransferTicks,
  lanes,
  queueLimit,
  productionBatchLimit,
  partners,
  startsVeteran,
  firingCycle,
} from './strategy.js'
export { terrainSpeed, allied, CELL, PARACHUTE_TICKS } from './model.js'
export { findPath, regions, staticRegions } from './path.js'
export { localRegions } from './connectivity.js'
export { changedAmounts } from './survey.js'
export {
  acceptsRally,
  unitLane,
  driveable,
  repairBay,
  rampTurns,
  building,
  footprint,
  siteOrigin,
  siteClear,
  withinBase,
  ring,
  wallLine,
  neighbors,
} from './foundation.js'
export { bunkerPosition, bunkerHeading } from './bunker.js'
export { canCharge, canDisguiseAs, entryAction, nearestBridge, tractorTarget } from './interaction.js'
export { rocketPath, rocketStep } from './rocket.js'
export {
  planeBank,
  bankOffset,
  planeHeight,
  planeFall,
  planeDrift,
  type Drift,
  wreckHeight,
  wreckDuration,
} from './flight.js'
export {
  flightTicks,
  flightFraction,
  shellTrajectory,
  shellFlight,
  turretMuzzle,
  verticalBomb,
  guidedLaunch,
  guidedFlight,
  radialDirection,
  sonicArrival,
} from './trajectory.js'
export { continuation, encodePlan, maxPlanSteps, planStep } from './plan.js'
export type { PlanStep, Continuation } from './plan.js'
export { nearest, withinForceShield } from './base.js'
export { canTarget, canReachGround } from './targeting.js'
export { lineOfFire } from './fire-line.js'
