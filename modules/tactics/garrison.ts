import type { Actor, GameWorld, ReadRules, Point } from './model.js'
import { building } from './foundation.js'

export function infantryPost(rules: ReadRules, type: string) {
  const cfg = rules.strategy
  if (!cfg?.timing || !building(cfg.products[type]!)) return false
  const tags = rules.units[type]!.tags
  return tags.includes('garrison') || (tags.includes('open') && !tags.includes('tankbunker'))
}

// BuildingClass::Mission_Guard, 0x4497E4 and 0x449A01. Unarmed buildings
// with HasStupidGuardMode disabled sleep for three normal guard periods.
function emptyPeriod(w: GameWorld, e: Actor) {
  const cfg = w.rules.strategy!
  return cfg.products[e.type]!.hasStupidGuardMode === false
    ? 3 * (cfg.timing!.guardMissionRate ?? 26) + w.random.below('guard:unoccupied', 3)
    : 100
}

export function emptyPost(w: GameWorld, e: Actor) {
  const s = e.parts.service!
  s.guardAt = w.tick + emptyPeriod(w, e)
  s.scanAfter = w.tick + 45
  delete s.gunner
}

export function admitCrew(w: GameWorld, e: Actor, interrupt: () => void) {
  const s = e.parts.service!
  const time = w.rules.strategy!.timing!
  let pulse = s.guardAt ?? w.tick
  if (!s.passengers.length) {
    // Neutral structures need no work every tick. Advance the idle timer
    // on the first arrival, preserving its phase across the ownership change.
    if (w.rules.strategy!.products[e.type]!.hasStupidGuardMode !== false && pulse < w.tick)
      pulse += Math.ceil((w.tick - pulse) / 100) * 100
    while (pulse < w.tick) pulse += emptyPeriod(w, e)
    s.scanAfter = Math.max(w.tick, s.scanAfter)
    if (!e.owner) s.scanAfter += (time.guardRate ?? 27) + w.random.below('guard:entry', 3)
  } else if (s.automatic && e.parts.order.kind === 'attack') {
    // A late arrival invalidates the automatic target. Keep the shared
    // trigger's reload and the rotation through the existing crew.
    interrupt()
    if (pulse <= w.tick)
      pulse = w.tick + 1 + (time.guardAARate ?? 14) + w.random.below('guard:mission', 3)
    s.scanAfter = w.tick + 4 + w.random.below('guard:entry', 5)
  } else return
  s.guardAt = pulse
}

export function postOpen(rules: ReadRules, hp: number, maxHp: number) {
  const cfg = rules.strategy
  return cfg?.timing ? hp * 100 > maxHp * (cfg.conditionRed ?? 25) : hp * 3 > maxHp
}

// The occupants all appear at the centre of the same free cell. Probe
// from the south-east corner up the east wall, then west along the south
// wall (bunker-squad / blocked / side). Return standing places separately
// so movement can reserve subcells before the men fan out.
export function escapePost(
  at: Point,
  box: { width: number; height: number },
  exit: (p: Point) => Point | undefined,
) {
  const east = at.x + box.width,
    south = at.y + box.height,
    north = at.y - 1,
    west = at.x - 1
  const edge: Point[] = []
  for (let y = south; y >= north; y--) edge.push({ x: east, y })
  for (let x = east - 1; x >= west; x--) edge.push({ x, y: south })
  for (let x = at.x; x < east; x++) edge.push({ x, y: north })
  for (let y = north; y < south; y++) edge.push({ x: west, y })
  let mouth: Point | undefined
  for (const candidate of edge) {
    mouth = exit(candidate)
    if (mouth) break
  }
  if (!mouth) return
  const dx = mouth.x === east ? 1 : mouth.x === west ? -1 : 0
  const dy = mouth.y === south ? 1 : mouth.y === north ? -1 : 0
  const destinations: Point[] = []
  for (const [x, y] of [
    [1, 0],
    [0, 1],
    [1, -1],
    [1, 1],
    [-1, 1],
    [0, -1],
    [-1, 0],
    [-1, -1],
  ] as const) {
    if (x * dx + y * dy < 0) continue
    const p = exit({ x: mouth.x + x, y: mouth.y + y })
    if (p) destinations.push(p)
  }
  const slots = [4, 2, 3]
  return {
    mouth,
    places: slots.flatMap((slot) => [...destinations, mouth].map((cell) => ({ cell, slot }))),
  }
}
