import type { GameWorld, Actor } from './model.js'
import { position, terrainSpeed } from './model.js'
import {
  surface,
  building,
  footprint,
  ring,
  emitUnit,
  occupiedCells,
  pointKey,
  house,
  tagged,
  spec,
  service,
} from './base.js'

// A destroyed, crewed vehicle without passenger space makes one roll.
// A pilot belongs to the current owner, even for captured vehicles.
// Armed vehicles may yield a technician instead (0x707D20, 0x7381D5).
function escapeDriver(w: GameWorld, site: Actor, owner: number) {
  const cfg = w.rules.strategy!,
    d = spec(w, site)
  if (d.group !== 'vehicle' || !d.crewed || d.occupants || !cfg.crewEscape) return
  const side = cfg.sides[house(w, owner).faction]!
  if (!side.crew || w.random.below('crew:driver', 100) >= cfg.crewEscape) return
  const armed = w.rules.units[site.type]!.weapons.length
  const type =
    armed && side.technician && w.random.below('crew:technician', 100) < 15 ? side.technician : side.crew
  const p = position(site),
    unit = w.rules.units[type]!
  if (!terrainSpeed(surface(w), unit.movement, p) || occupiedCells(w, 0).has(pointKey(w, p))) return
  const actor = emitUnit(w, owner, type, p)
  const high = Math.max(1, Math.floor(unit.hp / 2))
  actor.parts.health.hp = high <= 5 ? high : 5 + w.random.below('crew:health', high - 4)
  service(actor).origin = 'survivor'
}

// Called after removing the wreck. A crew can use the former footprint,
// but cannot overlap an evacuee or a vehicle on its apron.
export function survivors(w: GameWorld, site: Actor, owner: number, sold: boolean, refund?: number) {
  if (!w.rules.strategy || !owner) return
  const config = w.rules.strategy,
    box = spec(w, site),
    h = house(w, owner)
  if (h.eliminated) return
  if (!building(box)) {
    if (!sold) escapeDriver(w, site, owner)
    return
  }
  if (tagged(w.rules, site.type, 'wall')) return
  const side = config.sides[h.faction]!
  const legacy = sold && config.sellSurvivor && !side.crew
  if (!legacy && (!box.crewed || !side.crew || !side.survivorDivisor)) return
  if (sold && !config.sellSurvivor) return
  if (!sold && site.parts.service?.sale && w.tick >= site.parts.service.sale.start + 2) return
  const value =
    (sold && config.timing ? refund : undefined) ??
    Math.floor((w.rules.units[site.type]!.cost * config.refund) / 100)
  if (!value) return
  const count = legacy ? 1 : Math.min(5, Math.max(1, Math.floor(value / side.survivorDivisor!)))
  const origin = position(site),
    busy = occupiedCells(w)
  const cells = [...footprint(origin, box)].filter((p) => !busy.has(pointKey(w, p)))
  const outside = [...ring(origin, box.width, box.height)].filter((p) => !busy.has(pointKey(w, p)))
  for (let n = 0; n < count; n++) {
    const type =
      side.engineer && tagged(w.rules, site.type, 'yard') && n === count - 1
        ? side.engineer
        : (side.crew ?? side.infantry)
    const move = w.rules.units[type]!.movement
    const choices = cells.filter((p) => terrainSpeed(surface(w), move, p))
    const at = choices.length
      ? choices[w.random.below('crew:escape', choices.length)]!
      : outside.find((p) => terrainSpeed(surface(w), move, p))
    if (!at) continue
    const actor = emitUnit(w, owner, type, at)
    if (spec(w, actor).trainable && h.spyTech.includes('veteran-infantry'))
      service(actor).xp = w.rules.units[type]!.cost * config.veteranRatio
    if (!choices.length) outside.splice(outside.indexOf(at), 1)
    else {
      cells.splice(cells.indexOf(at), 1)
      const exit = outside.find((p) => terrainSpeed(surface(w), move, p))
      if (exit) {
        outside.splice(outside.indexOf(exit), 1)
        actor.parts.order = { kind: 'move', destination: exit }
      }
    }
  }
}
