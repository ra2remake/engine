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

// Called only after removing the building. A crew can use the former
// footprint, but cannot overlap an evacuee or a vehicle on its apron.
export function survivors(w: GameWorld, site: Actor, owner: number, sold: boolean) {
  if (!w.rules.strategy || !owner) return
  const config = w.rules.strategy,
    box = spec(w, site),
    h = house(w, owner)
  if (!building(box) || tagged(w.rules, site.type, 'wall')) return
  const side = config.sides[h.faction]!
  const legacy = sold && config.sellSurvivor && !side.crew
  if (!legacy && (!box.crewed || !side.crew || !side.survivorDivisor)) return
  if (sold && !config.sellSurvivor) return
  const value = Math.floor((w.rules.units[site.type]!.cost * config.refund) / 100)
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
