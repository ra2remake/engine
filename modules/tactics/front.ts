import { findExit, house, occupiedCells, sameLayer, spec, surface } from './base.js'
import { routeKey } from './layers.js'
import { facing, spawnUnit, terrainSpeed, type GameWorld, type Point } from './model.js'

// Form up across the road, with the lead unit ahead of the other ranks.
// The same offsets follow the road bearing on each side of the battlefield.
function deployment(origin: Point, next: Point, index: number, flank: number) {
  const dx = Math.sign(next.x - origin.x),
    dy = Math.sign(next.y - origin.y)
  const back = Math.ceil(index / 3),
    side = flank + (index % 3 === 0 ? 0 : index % 3 === 1 ? -1 : 1)
  return { x: origin.x - back * dx - side * dy, y: origin.y - back * dy + side * dx }
}

// Wave membership, income and regeneration are computed from simulation time.
// Saves, offline matches and the server therefore share the same boundaries.
export function updateFront(w: GameWorld) {
  const front = w.rules.map.match?.front
  if (!front) return
  const elapsed = w.tick - front.firstWave
  const wave = elapsed >= 0 && elapsed % front.period === 0 ? elapsed / front.period : -1
  const payday = w.tick > 0 && w.tick % w.rules.tickRate === 0
  if (!payday && wave < 0) return
  if (payday)
    for (const id of w.state.players) {
      const h = house(w, id)
      if (h.eliminated || front.bases.some((b) => b.owner === id)) continue
      const amount = front.income + (front.bonuses[h.country]?.income ?? 0)
      h.credits += amount
      h.passiveIncome += amount
    }
  const remaining = new Map<number, number>()
  for (const { owner } of front.bases) {
    const h = house(w, owner)
    if (h.eliminated) continue
    h.credits = 0
    remaining.set(owner, front.cap)
  }
  for (const e of w.roster()) {
    const count = remaining.get(e.owner)
    if (count === undefined || e.parts.missile) continue
    const group = spec(w, e).group
    if (group === 'structure' || group === 'defense') {
      if (payday) e.parts.health.hp = Math.min(w.rules.units[e.type]!.hp, e.parts.health.hp + front.regen)
    } else if (wave >= 0 && (group === 'infantry' || group === 'vehicle'))
      remaining.set(e.owner, count - 1)
  }
  if (wave < 0) return
  const bases = front.bases
  const lanes = Math.max(...bases.map((b) => b.routes.length))
  const floor = surface(w)
  const ground = occupiedCells(w)
  let air: Set<number> | undefined
  const key = (p: Point) => routeKey(floor.map.width, floor.map.height, p)
  // Simultaneous hits and movement reservations can be decided by entity ID.
  // Interleave opposing squads, rotating which side goes first each wave.
  const first = (w.state.random.seed + wave) % bases.length
  for (const [index, type] of front.waves[wave % front.waves.length]!.entries())
    for (let i = 0; i < lanes; i++)
      for (let j = 0; j < bases.length; j++) {
        const { owner, routes } = bases[(first + j) % bases.length]!
        const count = remaining.get(owner) ?? 0
        if (count <= 0 || i >= routes.length) continue
        // Share the last few spaces across lanes when nearing the cap.
        const lane = (i + wave) % routes.length
        const route = routes[lane]!
        const origin = route[0]!
        const movement = w.rules.units[type]!.movement
        const taken = movement === 'air' ? (air ??= occupiedCells(w, 0, true)) : ground
        // Stagger road entries so the two columns need not contest the
        // very same line on all lanes. A single road stays centered.
        const at = deployment(origin, route[1]!, index, routes.length >= 3 ? (lane % 3) - 1 : 0)
        const preferred = movement === 'air' ? at : sameLayer(floor, origin, at)
        const cell =
          terrainSpeed(floor, movement, preferred) && !taken.has(key(preferred))
            ? preferred
            : findExit(w, origin, type, undefined, 4)
        if (!cell) continue
        taken.add(key(cell))
        spawnUnit(w, { owner, type, ...cell, direction: facing(origin, route[1]!) * 32 })
        remaining.set(owner, count - 1)
      }
}
