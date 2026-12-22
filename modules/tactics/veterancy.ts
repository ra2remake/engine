import type { ReadActor, ReadRules } from './model.js'

// Keep a single integer ledger for ranks, occupants, pilots and saves.
// Nine 300-credit kills meet a 2700-credit threshold exactly.
export interface Experience {
  xp: number
}
export function progress(x: Readonly<Experience>, cost: number) {
  return x.xp / cost
}
export function assignedExperience(percent: number, cost: number): Experience {
  return { xp: Math.floor((Math.min(200, percent) * cost) / 100) }
}
export function earnExperience(rules: ReadRules, type: string, x: Experience, price: number) {
  const cfg = rules.strategy!
  const threshold = rules.units[type]!.cost * cfg.veteranRatio
  if (!cfg.products[type]!.trainable || !threshold || !price) return
  x.xp = Math.min(threshold * 2, x.xp + price)
}
export function copyExperience(dest: Experience, source: Readonly<Experience>) {
  dest.xp = source.xp
}

export function experienceLevel(rules: ReadRules, type: string, x: Readonly<Experience>) {
  // Trainable controls earning XP (kills, crates and production).
  // Missions can still assign an explicit rank to a non-trainable unit.
  const price = Math.max(1, rules.units[type]!.cost)
  const cfg = rules.strategy!
  return Math.min(2, Math.floor(progress(x, price * cfg.veteranRatio)))
}
export function rank(rules: ReadRules, e: ReadActor) {
  return experienceLevel(rules, e.type, e.parts.service!)
}
export function skilled(rules: ReadRules, type: string, level: number, ability: string) {
  if (!level) return false
  const d = rules.strategy!.products[type]!
  return d.veteranAbilities.includes(ability) || (level === 2 && d.eliteAbilities.includes(ability))
}
export function trained(rules: ReadRules, e: ReadActor, ability: string) {
  return skilled(rules, e.type, rank(rules, e), ability)
}
