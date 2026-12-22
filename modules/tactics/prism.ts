import { center, level, service, spec, tagged, type Network } from './base.js'
import { effect } from './combat.js'
import { type Actor, type GameWorld } from './model.js'
import { operational } from './targeting.js'
import { leptonDistance } from './trajectory.js'

type Grid = (owner: number) => Network

// BuildingClass 0x44B349..0x44B595. Each successful search consumes
// this tick. The shooter starts its own warm-up only after the last one.
// The first equally distant tower wins in the house's building list.
export function enlist(w: GameWorld, leader: Actor, currentGrid: Grid) {
  const cfg = w.rules.strategy!,
    s = service(leader)
  if ((s.prismHelpers?.length ?? 0) >= cfg.prismMax || !leader.owner || currentGrid(leader.owner).low)
    return false
  const at = center(w.rules, leader)
  const limit = w.rules.weapons[spec(w, leader).secondary]?.range
  if (!limit) return false
  let best: Actor | undefined,
    nearest = Infinity
  for (const a of w.entities()) {
    if (a.id === leader.id || a.owner !== leader.owner || a.type !== leader.type) continue
    // Guard scans run in a separate pass here. In the original object
    // loop a later tower has not yet acquired its new target this tick.
    const candidate = service(a)
    const pending = a.id > leader.id && candidate.automatic && candidate.guardAt === w.tick
    if (
      (a.parts.order.kind !== 'idle' && !pending) ||
      a.parts.weapon.readyAt > w.tick + Number(pending) ||
      a.parts.weapon.fireAt !== null ||
      candidate.assisting ||
      s.prismHelpers?.includes(a.id) ||
      !operational(w, a, currentGrid)
    )
      continue
    const p = center(w.rules, a)
    const d = leptonDistance(
      (p.x - at.x) * 256,
      (p.y - at.y) * 256,
      (level(w.rules, p) - level(w.rules, at)) * 104,
    )
    if (d * 100 <= limit && d < nearest) {
      nearest = d
      best = a
    }
  }
  if (!best) return false
  const windup = w.rules.units[best.type]!.windup
  // A helper earlier in the object list has already run its countdown.
  service(best).assisting = {
    ...at,
    leader: leader.id,
    at: w.tick + windup + Number(best.id < leader.id),
  }
  ;(s.prismHelpers ??= []).push(best.id)
  return true
}

// A Guard scan can select an enemy during the charge. Finish assisting
// before the new order can start its own cycle. No damaging shot, ROF
// jitter, LastShot update or recursive request is made for this laser.
export function assist(w: GameWorld, helper: Actor, currentGrid: Grid) {
  const s = service(helper),
    link = s.assisting!
  if (link.at > w.tick) return
  delete s.assisting
  const leader = w.get(link.leader)
  if (!leader || !service(leader).prismHelpers?.includes(helper.id)) return
  if (leader.owner !== helper.owner || !operational(w, helper, currentGrid)) {
    const state = service(leader)
    state.prismHelpers = state.prismHelpers!.filter((id) => id !== helper.id)
    if (!state.prismHelpers.length) delete state.prismHelpers
    return
  }
  const cfg = w.rules.strategy!
  helper.parts.weapon.readyAt = w.tick + cfg.prismDelay
  effect(w, 'weapon:fired', {
    entity: helper.id,
    unit: helper.type,
    owner: helper.owner,
    weapon: spec(w, helper).secondary,
    ...center(w.rules, helper),
    aimX: link.x,
    aimY: link.y,
    due: w.tick,
    ...(leader && tagged(w.rules, leader.type, 'prism') ? { target: leader.id } : {}),
    supportBeam: true,
  })
}

// Apply the configured percentage once, before armour.
export function prismDamage(base: number, count: number, modifier: number) {
  return Math.floor((base * (100 + count * modifier)) / 100)
}
