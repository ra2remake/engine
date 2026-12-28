import { pointKey, spec, tagged, building, footprint } from './base.js'
import { position } from './model.js'
import type { GameWorld, Actor, Point, ReadRules } from './model.js'

// Native OverlayData 255 defers the draw until pickup. The simulation's
// explicit crate IDs are independent of the engine's powerup table order.
export const unspecified = 255
export const money = 3
// In single-player maps an uncontrolled house cannot enter a crate
// cell. In multiplayer each player can collect their own rewards.
export function mayCollect(
  w: { rules: ReadRules; state: { players: readonly number[] } },
  owner: number,
) {
  const match = w.rules.map.match
  return (
    !match?.soloCrates ||
    owner === w.state.players[0] ||
    !!match.crateHouses?.includes(match.countries[owner]!)
  )
}
export function placeCrate(w: GameWorld, at: Point, reward: number, timed = false) {
  const crates = w.globals.economy!.crates,
    k = pointKey(w, at)
  const cfg = w.rules.strategy!
  // The minimum and maximum clamp the startup count only. A wreck
  // can still add a box up to the 256 physical slots.
  const remains = w.globals.economy!.rubble
  if (
    remains &&
    Object.values(remains).some((p) => {
      const d = cfg.products[p.type]!
      return at.x >= p.x && at.x < p.x + d.width && at.y >= p.y && at.y < p.y + d.height
    })
  )
    return
  if (crates[k] || (cfg.timing && Object.keys(crates).length >= 256)) return
  if (timed && cfg.timing && w.rules.map.match!.crates && !w.rules.map.match!.soloCrates) {
    // 0x4A1868 draws a lifetime between 0.5 and 2 times CrateRegen.
    const delay = cfg.crateDelay / (w.rules.map.match!.crateRate ?? 1)
    const lifespan = Math.floor(
      delay / 2 + (delay * 1.5 * w.random.below('crates:lifetime', 1000001)) / 1000000,
    )
    crates[k] = { ...at, reward, expires: w.tick + Math.max(1, lifespan) }
  } else crates[k] = { ...at, reward }
}

export function wreckCrate(w: GameWorld, actor: Actor) {
  const match = w.rules.map.match!
  const has = (name: string) => tagged(w.rules, actor.type, name)
  if (building(spec(w, actor))) {
    // 0x4421AA requests the anchor cell. The empty-overlay check at
    // 0x4A192F rejects it when LeaveRubble has already filled that cell.
    // 0x45F160 requires a fourth foundation frame. A rubble overlay
    // covers the entire foundation. Vehicles can cross it freely.
    if (has('rubble') && !spec(w, actor).noRubbleArt) {
      const eco = w.globals.economy!,
        at = position(actor)
      for (const p of footprint(at, spec(w, actor))) delete eco.crates[pointKey(w, p)]
      const remains = (eco.rubble ??= {})
      remains[pointKey(w, at)] = { ...at, type: actor.type }
      return
    }
    if (!has('crate-beneath')) return
    placeCrate(w, position(actor), has('money-crate') ? money : unspecified, true)
  } else if (
    has('carries-crate') &&
    (match.soloCrates || match.crates) &&
    (has('train') ? match.trainCrate : match.truckCrate)
  ) {
    placeCrate(w, position(actor), unspecified, true)
  }
}
