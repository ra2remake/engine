import { inside, position } from './model.js'
import type { Actor, GameWorld, Point, ReadRules } from './model.js'

export interface Debris {
  image: string
  x: number
  y: number
  lift: number
  flight: number
  weapon?: string
  trail?: string
  spacing?: number
}

// One public scatter seed per visible wreck. Both the simulation and
// renderer reconstruct the same fragments without sharing a live RNG.
function sequence(seed: number) {
  let state = seed | 0
  return (span: number) => {
    state = (state + 0x6d2b79f5) | 0
    let a = Math.imul(state ^ (state >>> 15), 1 | state)
    a = (a + Math.imul(a ^ (a >>> 7), 61 | a)) ^ a
    return Math.floor((((a ^ (a >>> 14)) >>> 0) * span) / 4294967296)
  }
}

// BounceClass::Update (0x439B00) subtracts 1.4 from vertical speed
// before advancing. The sprite starts at 20 leptons, the internal arc at 30.
export function debrisHeight(lift: number, age: number) {
  return age <= 0 ? 20 : Math.max(0, Math.floor(30 + age * lift - 0.7 * age * (age + 1)))
}

export function debrisPlan(rules: ReadRules, type: string, seed: number) {
  const d = rules.strategy?.products[type],
    cfg = rules.strategy?.debris
  const parts: Debris[] = []
  if (!d || !cfg) return parts
  const next = sequence(seed)
  // 0x7022AD passes MaxDebris - 1 to the inclusive range function.
  const lo = d.minDebris ?? 0,
    hi = d.maxDebris ?? 0
  const count = lo + next(Math.max(1, hi - lo))
  const tires = d.tireLimit ? Math.min(count, next(d.tireLimit)) : 0
  // Use the full configured list, including the six small debris types
  // lost by the original executable's fixed-length INI buffer.
  const choices = d.debrisAnims?.length ? d.debrisAnims : cfg.metallic
  for (let i = 0; i < count; i++) {
    if (i < tires) {
      parts.push({ image: 'tire', x: next(20) - 10, y: next(20) - 10, lift: 28 + next(5), flight: 150 })
      continue
    }
    const image = choices[next(choices.length)]
    const part = image && cfg.pieces[image]
    if (!part) continue
    // The measured launch envelope is explicit, including the upper
    // bound absent from ART. Both horizontal components vary independently.
    const lift = part.lift + next(part.maxLift - part.lift + 1)
    const x = next(2 * part.speed) - part.speed,
      y = next(2 * part.speed) - part.speed
    let flight = 1
    while (debrisHeight(lift, flight) > 0) flight++
    parts.push({
      image,
      x,
      y,
      lift,
      flight,
      ...(part.weapon ? { weapon: part.weapon } : {}),
      ...(part.trail ? { trail: part.trail, spacing: part.spacing } : {}),
    })
  }
  return parts
}

// 0x423DF3 returns early on debris with no ExpireAnim (wood and masonry).
// Metal impacts use the regular HE area-damage path, including friendly
// units. The debris has no shooter and earns no veterancy for the killer.
export function shedDebris(w: GameWorld, actor: Actor, at: Point = position(actor)) {
  const d = w.rules.strategy!.products[actor.type]!
  if (!w.rules.strategy!.debris || (!d.maxDebris && !d.minDebris)) return
  const seed = w.random.below('debris:scatter', 0x40000000)
  const originX = at.x * 256 + (d.width - 1) * 128
  const originY = at.y * 256 + (d.height - 1) * 128
  for (const v of debrisPlan(w.rules, actor.type, seed)) {
    if (!v.weapon) continue
    const blast = {
      x: Math.round(originX + v.x * v.flight),
      y: Math.round(originY + v.y * v.flight),
      z: 0,
    }
    const cell = { x: Math.round(blast.x / 256), y: Math.round(blast.y / 256) }
    if (!inside(w.rules.map, cell)) continue
    w.globals.shots.push({
      ...cell,
      source: actor.id,
      owner: 0,
      weapon: v.weapon,
      deathExplosion: true,
      blast,
      due: w.tick + v.flight,
      air: false,
    })
  }
  return seed
}

// Each foundation cell gets one explosion with up to 64 leptons of
// jitter per axis. Do not let cosmetic animation choices affect damage.
export function wreckBlasts(
  width: number,
  height: number,
  images: readonly string[],
  seed: number,
  building: boolean,
) {
  const next = sequence(seed ^ 0x7f4a7c15)
  const effects: { x: number; y: number; delay: number; image: string }[] = []
  if (!images.length) return effects
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const image = images[next(images.length)]!
      if (!image || image === 'none') continue
      effects.push({
        x: (2 * x + 1 - width) * 128 + (building ? next(129) - 64 : 0),
        y: (2 * y + 1 - height) * 128 + (building ? next(129) - 64 : 0),
        delay: building ? next(5) : 0,
        image,
      })
    }
  return effects
}
