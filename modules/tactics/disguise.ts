import type { GameWorld, Actor, ReadRules, ReadActor } from './model.js'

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
  if (
    tags.includes('dive') ||
    (rules.strategy?.timing && (e.parts.service?.cloak || tags.includes('stealth')))
  )
    return submerged(e, tick)
  return (
    !!(
      e.parts.service?.cloak ||
      tags.includes('stealth') ||
      (tags.includes('camo') && !rules.strategy!.products[e.type]!.camouflageDelay && !e.parts.motor.next)
    ) && e.parts.weapon.readyAt <= tick
  )
}
// Values correspond to TechnoClass +0x220. State 3 counts all stages
// down to zero, state 1 becomes hidden at the midpoint of the fade.
export function cloakState(e: ReadActor, tick: number) {
  const s = e.parts.service
  if (s?.surfacedUntil === undefined || tick >= s.surfacedUntil) return 2
  if (tick < (s.revealedAt ?? 0)) return 3
  if (tick < (s.recloakAt ?? 0)) return 0
  return 1
}
export function initialCloak(tick: number, stages: number, speed: number) {
  return { surfacedUntil: tick + Math.ceil(stages / 2) * speed }
}

export function uncloak(w: GameWorld, e: Actor, forWeapon = false, fireAt = w.tick) {
  const s = e.parts.service,
    cfg = w.rules.strategy
  if (!s || !cfg?.timing || (!s.cloak && !w.rules.units[e.type]!.tags.includes('stealth'))) return true
  const stages = cfg.cloakingStages ?? 9,
    speed = cfg.products[e.type]!.cloakingSpeed ?? 1
  const fade = (stages - 1) * speed
  const phase = cloakState(e, w.tick)
  if (phase === 1 || phase === 2) {
    if (forWeapon && w.tick + fade < fireAt) return false
    // 0x7036EB uses the unit-specific delay for every stage. Another
    // hit in state 3 or 0 does not restart the exposure timer.
    s.revealedAt = w.tick + fade
    s.recloakAt = s.revealedAt + Math.max(1, cfg.cloakDelay ?? 17)
    s.surfacedUntil = s.recloakAt + Math.ceil(stages / 2) * speed
  } else if (forWeapon && s.recloakAt !== undefined && s.recloakAt <= w.tick + 1) {
    // A boat tracking a target with a revealing weapon remains exposed
    // between salvos, even after CloakDelay has elapsed.
    s.recloakAt = w.tick + 2
    s.surfacedUntil = s.recloakAt + Math.ceil(stages / 2) * speed
  }
  return w.tick >= (s.revealedAt ?? 0)
}
export function submerged(e: ReadActor, tick: number) {
  const s = e.parts.service
  if (s?.surfacedUntil !== undefined) return s.revealedAt === undefined || tick >= s.surfacedUntil
  return !s?.lastHit || tick >= s.lastHit + 60
}
