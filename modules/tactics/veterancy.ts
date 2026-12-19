import type { ReadActor, ReadRules } from './model.js'

// Occupants and deployed vehicles keep experience in the same cost units.
// Elite abilities add to the previous rank. Repeated names do not stack.
export function experienceLevel(rules: ReadRules, type: string, xp: number) {
  const price = rules.units[type]!.cost
  const cfg = rules.strategy!
  if (!price || !cfg.products[type]!.trainable) return 0
  return Math.min(2, Math.floor(xp / (price * cfg.veteranRatio)))
}
export function rank(rules: ReadRules, e: ReadActor) {
  return experienceLevel(rules, e.type, e.parts.service!.xp)
}
export function skilled(rules: ReadRules, type: string, level: number, ability: string) {
  if (!level) return false
  const d = rules.strategy!.products[type]!
  return d.veteranAbilities.includes(ability) || (level === 2 && d.eliteAbilities.includes(ability))
}
export function trained(rules: ReadRules, e: ReadActor, ability: string) {
  return skilled(rules, e.type, rank(rules, e), ability)
}
