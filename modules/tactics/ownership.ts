import { siteChanged } from './site-event.js'
import type { Actor, GameWorld } from './model.js'
import { position, stop } from './model.js'
import { detach, effect } from './combat.js'
import { occupationBenefits, service } from './base.js'
export function transferBuilding(w: GameWorld, b: Actor, owner: number) {
  const s = service(b),
    previous = b.owner
  occupationBenefits(w, b, owner, !previous)
  if (w.rules.strategy!.products[b.type]!.needsEngineer) {
    if (owner) s.commissioned = true
    else delete s.commissioned
  }
  delete s.announced
  s.charge = 0
  s.repairing = false
  delete s.repairSuppressed
  s.rally = null
  detach(w, b)
  stop(b)
  delete s.plan
  b.owner = owner
  b.parts.control.originalOwner = owner
  siteChanged(w, b, 'capture')
  effect(
    w,
    'building:captured',
    { previous, owner, entity: b.id, unit: b.type, ...position(b) },
    previous,
  )
}
