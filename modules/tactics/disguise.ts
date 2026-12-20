import type { ReadRules, ReadActor } from './model.js'

// Disguises belong to simulation state. A viewer that cannot identify a
// contact gets only the visible disguise, never a recoverable original id
// for a piece of scenery.
export function disguise(rules: ReadRules, e: ReadActor, tick: number) {
  const s = e.parts.service
  if (!s || !e.owner || !rules.strategy) return
  const delay = rules.strategy.products[e.type]!.camouflageDelay
  if (delay && tick >= (s.coverAt ?? delay) && !e.parts.motor.next && e.parts.weapon.fireAt === null)
    return 'tree'
  if (s.disguise) return s.disguise
  // The initial uniform belongs to the unit's home country. Neither a hit
  // nor a temporary change of controller can issue a disguise order.
  if (rules.units[e.type]!.tags.includes('permanent-disguise')) {
    const owner = e.parts.control.originalOwner || e.owner
    const side = rules.map.match!.factions[owner]!
    const type = rules.strategy.sides[side]?.disguise
    if (type) return { type, owner }
  }
  return undefined
}

// Recognition is personal. A mind controller or a sentry may pursue a spy
// without revealing that contact to other weapons or to the output port.
export function recognizesUniform(rules: ReadRules, observer: ReadActor) {
  const tags = rules.units[observer.type]!.tags
  return tags.includes('detect-disguise') || tags.includes('tether')
}
export function pursuesSpy(rules: ReadRules, observer: ReadActor, target: ReadActor) {
  return (
    !!rules.units[observer.type]!.speed &&
    !observer.parts.service?.deployed &&
    rules.units[target.type]!.tags.includes('disguise') &&
    recognizesUniform(rules, observer)
  )
}

// The ability to copy uniforms is separate from concealment. Without a
// uniform a normal spy can be seen and targeted like any other soldier.
export function concealed(rules: ReadRules, e: ReadActor, tick: number) {
  const tags = rules.units[e.type]!.tags
  if (tags.includes('dive')) return submerged(e, tick)
  return (
    !!(
      e.parts.service?.cloak ||
      tags.includes('stealth') ||
      (tags.includes('camo') && !rules.strategy!.products[e.type]!.camouflageDelay && !e.parts.motor.next)
    ) && e.parts.weapon.readyAt <= tick
  )
}
export function submerged(e: ReadActor, tick: number) {
  const hit = e.parts.service?.lastHit
  return tick >= (e.parts.service?.surfacedUntil ?? 0) && (!hit || tick >= hit + 60)
}
