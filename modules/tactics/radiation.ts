import { percentFloor } from './precision.js'
import { leptonDistance } from './trajectory.js'
import { airborne } from './displacement.js'
import type { GameWorld, Point } from './model.js'
import { CELL, distanceSquared, position } from './model.js'
import { building, spec, tagged } from './base.js'
import { injure } from './combat.js'
import type { Strategy, Economy } from './strategy.js'
import type { DeepReadonly } from '../../packages/contracts/data.js'

type Site = Economy['hazards'][number]

export function levelAt(cfg: DeepReadonly<Strategy>, site: DeepReadonly<Site>, tick: number) {
  const field = site.radiation
  if (!field) return 0
  if (cfg.timing) {
    // RadLevelDelay divides the site's duration into whole decay steps.
    // Level 500 at delay 90 loses 100 per step, level 100 expires at 90.
    const steps = Math.max(1, Math.floor((field.level * cfg.radiationScale) / cfg.radiationStep))
    const elapsed = Math.floor((tick - field.start) / cfg.radiationStep)
    return (field.level * Math.max(0, steps - elapsed)) / steps
  }
  return Math.max(
    0,
    field.level -
      Math.floor((tick - field.start) / cfg.radiationStep) *
        Math.ceil(cfg.radiationStep / cfg.radiationScale),
  )
}

// Deployment checks the unspent lifetime, not the discretely fading light
// or the clamped damage received by a unit standing on this cell.
function unspent(cfg: DeepReadonly<Strategy>, site: DeepReadonly<Site>, tick: number) {
  return Math.max(0, Math.floor((site.until - tick) / cfg.radiationScale))
}

export function needsRadiation(w: GameWorld, at: Point, level: number) {
  const old = w.globals.economy!.hazards.find((h) => h.radiation && h.at.x === at.x && h.at.y === at.y)
  return !old || old.until <= w.tick || unspent(w.rules.strategy!, old, w.tick) < Math.floor(level / 3)
}

// Every impact adds to the existing source on this cell. Its original
// footprint survives even if the new projectile has a different spread.
// Keep old map-trigger hazards distinct, since they explicitly specify damage.
export function radiationSite(w: GameWorld, at: Point, weapon: string, source: number) {
  const cfg = w.rules.strategy!,
    eco = w.globals.economy!
  const fresh = cfg.weapons[weapon]!.radiation
  if (!fresh) return
  const old = eco.hazards.find((h) => h.radiation && h.at.x === at.x && h.at.y === at.y)
  if (!cfg.timing && old && levelAt(cfg, old, w.tick) >= fresh) return
  const active = cfg.timing && old && old.until > w.tick ? old : undefined
  const level = fresh + (active ? unspent(cfg, active, w.tick) : 0)
  const spread = w.rules.weapons[weapon]!.radius / CELL
  const range = active?.range ?? (cfg.timing ? Math.floor(spread) : Math.max(1, Math.ceil(spread)))
  const until = w.tick + level * cfg.radiationScale
  const site = {
    at: { x: at.x, y: at.y },
    range,
    until,
    damage: 0,
    source,
    radiation: { level, start: w.tick, weapon },
  }
  if (old) Object.assign(old, site)
  else eco.hazards.push(site)
  // Application uses the global frame counter, independent of site age.
  eco.radiationNext ??= w.tick + cfg.radiationDelay - (cfg.timing ? w.tick % cfg.radiationDelay : 0)
}

function radiationAt(at: Point, h: Site, strength: number, native: boolean) {
  if (!native) {
    const r = h.range * CELL
    const dist = distanceSquared(at, h.at)
    return dist >= r * r ? 0 : Math.ceil((strength * (r - Math.floor(Math.sqrt(dist)))) / r)
  }
  // The cell receives a fraction of the initial level, with the radius
  // measured to the outer edge. This includes units in the last ring.
  const r = h.range * 256 + 128
  const remaining = r - leptonDistance((at.x - h.at.x) * 256, (at.y - h.at.y) * 256)
  if (remaining <= 0) return 0
  return (strength * remaining) / r
}

function radiationDamage(cfg: DeepReadonly<Strategy>, level: number, armor: string) {
  const capped = Math.min(cfg.radiationLimit, level)
  const ratio = cfg.radiationVerses[armor] ?? 100
  if (!cfg.timing) return Math.floor((capped * cfg.radiationDamage * ratio) / 10000)
  if (capped < 1 || !cfg.radiationDamage) return 0
  const base = Math.max(1, Math.floor((Math.floor(capped) * cfg.radiationDamage) / 100))
  return Math.min(cfg.maxDamage ?? 10000, percentFloor(base, ratio))
}

// Combine overlapping fields before applying the cap and armor multiplier.
// Work scales with active sources and actors, not the full map area.
export function applyRadiation(w: GameWorld) {
  const eco = w.globals.economy!,
    cfg = w.rules.strategy!
  if (eco.radiationNext === undefined) return
  const sites = eco.hazards.filter((h) => h.radiation)
  if (!sites.length) {
    delete eco.radiationNext
    return
  }
  if (w.tick < eco.radiationNext) return
  eco.radiationNext = w.tick + cfg.radiationDelay
  const sources = sites.map((h) => ({ h, level: levelAt(cfg, h, w.tick) }))
  for (const e of w.entities()) {
    if (!w.get(e.id) || building(spec(w, e)) || tagged(w.rules, e.type, 'radproof')) continue
    const d = w.rules.units[e.type]!
    if (airborne(w, e)) continue
    let level = 0,
      peak = 0,
      source: Site | undefined
    for (const { h, level: strength } of sources) {
      const value = radiationAt(position(e), h, strength, !!cfg.timing)
      if (value > peak) {
        peak = value
        source = h
      }
      level += value
    }
    const points = radiationDamage(cfg, level, d.armor)
    if (points && source) injure(w, e, points, source.source, true, undefined, source.radiation!.weapon)
  }
}
