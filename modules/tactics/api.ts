// Read-only tactics vocabulary and pure queries exposed to the renderer and
// decision makers. The session driver is responsible for command authority.
export type { Point, ReadRules, Rules } from './model.js'
export type { Row, Info, Signal, WitnessedUnit } from './observation.js'
export type { Lane } from './strategy.js'
export { lanes, partners, startsVeteran, firingCycle } from './strategy.js'
export { terrainSpeed, allied, CELL, PARACHUTE_TICKS } from './model.js'
export { regions, staticRegions } from './path.js'
export {
  unitLane,
  driveable,
  building,
  footprint,
  siteOrigin,
  siteClear,
  withinBase,
  ring,
  wallLine,
  neighbors,
} from './foundation.js'
export { entryAction, nearestBridge, tractorTarget } from './interaction.js'
export { flightTicks, flightFraction } from './trajectory.js'
export { continuation, encodePlan, maxPlanSteps, planStep } from './plan.js'
export type { PlanStep, Continuation } from './plan.js'
export { nearest } from './base.js'
export { canTarget } from './targeting.js'
