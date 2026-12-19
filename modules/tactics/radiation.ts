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
  return Math.max(
    0,
    field.level -
      Math.floor((tick - field.start) / cfg.radiationStep) *
        Math.ceil(cfg.radiationStep / cfg.radiationScale),
  )
}

// A repeated deployment on the same cell refreshes its one radiation source.
// Keep old map-trigger hazards distinct, since they explicitly specify damage.
export function radiationSite(w: GameWorld, at: Point, weapon: string, source: number) {
  const cfg = w.rules.strategy!,
    eco = w.globals.economy!
  const level = cfg.weapons[weapon]!.radiation
  if (!level) return
  const range = Math.max(1, Math.ceil(w.rules.weapons[weapon]!.radius / CELL))
  const until = w.tick + level * cfg.radiationScale
  const old = eco.hazards.find((h) => h.radiation && h.at.x === at.x && h.at.y === at.y)
  if (old && levelAt(cfg, old, w.tick) >= level) return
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
  eco.radiationNext ??= w.tick + cfg.radiationDelay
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
    if (airborne(w.rules, e)) continue
    let level = 0,
      peak = 0,
      source: Site | undefined
    for (const { h, level: strength } of sources) {
      const r = h.range * CELL
      const dist = distanceSquared(position(e), h.at)
      if (dist >= r * r) continue
      const value = Math.ceil((strength * (r - Math.floor(Math.sqrt(dist)))) / r)
      if (value > peak) {
        peak = value
        source = h
      }
      level += value
    }
    const points = Math.floor(
      (Math.min(cfg.radiationLimit, level) *
        cfg.radiationDamage *
        (cfg.radiationVerses[d.armor] ?? 100)) /
        10000,
    )
    if (points && source) injure(w, e, points, source.source, true, undefined, source.radiation!.weapon)
  }
}
