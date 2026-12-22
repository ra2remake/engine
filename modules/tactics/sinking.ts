import { service, spec, tagged } from './base.js'
import type { Actor, GameWorld } from './model.js'

// A sunken unit is no longer a valid target. Only the view needs its duration.
// The waterline is 0 and -400 still gets another step of 5
// (UnitClass update at 0x7364AF). Culling happens inside that update,
// whereas an incoming shell normally arrives later in the frame.
export function sink(w: GameWorld, ship: Actor, culled: boolean) {
  const cfg = w.rules.strategy
  if (!cfg?.timing) return
  const d = spec(w, ship)
  if (d.group !== 'naval') return
  if (
    !culled &&
    ((d.weight ?? 1000) < (cfg.shipSinkingWeight ?? 3000) ||
      tagged(w.rules, ship.type, 'organic') ||
      tagged(w.rules, ship.type, 'submerged'))
  )
    return
  const height = service(ship).hover?.height ?? 0
  return 81 + Math.floor(height / 5) - Number(culled)
}
