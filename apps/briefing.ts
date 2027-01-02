import type { Row, Point, ReadRules } from '../modules/tactics/api.js'
import {
  CellMask as PlacementMask,
  nearestBridge,
  terrainSpeed,
  footprint,
  siteClear,
  withinBase,
} from '../modules/tactics/api.js'
// Fixed terrain, advertised start slots and initial mineral and neutral sites are
// common to both the mission briefing and the player minimap. No live occupiers,
// live simulation objects, or opposing seat are supplied to a bot.
export function briefing(rules: ReadRules) {
  const {
    units,
    strategy,
    terrain,
    map: { tiles, width, levels, match, spawns, diagonal },
  } = rules
  // Small, content-only scenarios can omit the economy and skirmish layer.
  const empty: Record<string, never> = {}
  return {
    // Public scenario identity and setup options, independent of slot order.
    mapId: rules.map.id,
    startingCredits: match?.credits ?? 0,
    redeploy: match?.redeploy !== false,
    guns: rules.weapons,
    weapons: strategy?.weapons ?? empty,
    obstacles: Object.keys(match?.obstacles ?? empty).map(Number),
    teams: match?.teams ?? empty,
    // Lane objectives are public initial map sites. Current ownership,
    // damage and destruction still have to be scouted.
    ...(match?.front
      ? {
          front: {
            ...match.front,
            objectives: spawns
              .filter(
                (s) =>
                  match.front!.bases.some((b) => b.owner === s.owner) &&
                  ['structure', 'defense'].includes(strategy!.products[s.type]!.group),
              )
              .map(({ x, y, owner }) => ({ x, y, owner })),
          },
        }
      : {}),
    allyBase: match?.allyBase !== false,
    refund: strategy?.refund ?? 50,
    multipleFactory: strategy?.multipleFactory ?? 100,
    bridgeStrength: strategy?.bridgeStrength ?? 0,
    bridges: match?.bridges ?? empty,
    ...(match?.underDeck ? { underDeck: match.underDeck } : {}),
    repairHuts: spawns
      .filter((s) => !s.owner && units[s.type]!.tags.includes('repairhut'))
      .map(({ type, x, y }) => ({ type, x, y, group: nearestBridge(rules, { x, y }) })),
    units,
    products: strategy?.products ?? empty,
    terrain,
    tiles,
    width,
    levels,
    diagonal,
    starts: match?.starts ?? [],
    sites: spawns
      .filter(
        (s) =>
          s.owner === 0 &&
          strategy?.products[s.type]?.capturable &&
          !units[s.type]!.tags.includes('repairhut'),
      )
      .map(({ x, y, type }) => ({ x, y, type })),
    minerals: (match?.fields ?? []).map(({ x, y }) => ({ x, y })),
    // The columns are fixed map features. Never expose the next spawn,
    // the current stock or an occupant from outside the player's survey.
    oreVents: match?.grow && strategy?.mineDelay ? match.mines.map(({ x, y }) => ({ x, y })) : [],
  }
}
export type Briefing = ReturnType<typeof briefing>
// A breach frees a wall cell and removes a bridge cell. Only a seat's
// own observations can change its prediction for a ground order.
export function knownPassable(
  rules: ReadRules,
  movement: string,
  at: Point,
  broken: ReadonlySet<number>,
  vehicle = false,
) {
  const cell = at.y * rules.map.width + at.x
  const base = broken.has(cell) && rules.map.match?.underDeck?.[cell]
  if (base) return !!rules.terrain[base[0]!]?.[movement]
  if (
    !terrainSpeed(rules, movement, at) &&
    (at.under ||
      !rules.map.match?.underDeck?.[cell] ||
      !terrainSpeed(rules, movement, { ...at, under: true }))
  )
    return false
  if (movement === 'air') return true
  const { width, match } = rules.map
  const k = at.y * width + at.x
  if (broken.has(k)) return !match!.bridges[k]
  const wall = match!.obstacles[k]
  return !wall || (vehicle && rules.units[wall]!.tags.includes('light-wall'))
}
export function canPlace(
  b: Briefing,
  rows: readonly Row[],
  player: number,
  type: string,
  at: Point,
  blocked: Pick<ReadonlySet<number>, 'has'>,
  visible?: Pick<ReadonlySet<number>, 'has'>,
) {
  const d = b.products[type]!
  if (!siteClear(b, d, b.units[type]!.movement, at, blocked, visible)) return false
  return rows.some((r) => {
    const a = b.products[r.type]!
    if (
      !a.anchor ||
      (r.owner !== player &&
        !(
          b.allyBase &&
          b.teams[player] &&
          b.teams[player] === b.teams[r.owner] &&
          b.units[r.type]!.tags.includes('yard')
        ))
    )
      return false
    return withinBase(at, d, r, a)
  })
}
export function occupied(
  b: Briefing,
  rows: readonly Row[],
  minerals: Iterable<Point>,
  broken?: ReadonlySet<number>,
  rubble?: readonly (Point & { type: string })[],
) {
  return markOccupied(new Set<number>(b.obstacles), b, rows, minerals, broken, rubble)
}

// Placement and staging try several independent layouts in the same
// decision. Copying a bit per tile avoids rebuilding thousands of Set
// entries. Keep occupied() for callers that need Set iteration order.
export { PlacementMask }
// Only fixed map obstacles belong in the shared template. Apply damage,
// public rubble and live reservations to a private copy for each caller.
const foundations = new WeakMap<readonly number[], { size: number; mask: PlacementMask }>()
export function placementMask(...args: Parameters<typeof occupied>) {
  const [b] = args
  const size = b.width * b.tiles.length
  const source = b.obstacles
  const saved = foundations.get(source)
  if (saved?.size === size) return markOccupied(saved.mask.copy(), ...args)
  const mask = PlacementMask.empty(size)
  for (const k of source) mask.add(k)
  if (source.length >= 128 && Object.isFrozen(source))
    foundations.set(source, { size, mask: mask.copy() })
  return markOccupied(mask, ...args)
}
function markOccupied<T extends { add(k: number): void; delete(k: number): boolean }>(
  blocked: T,
  b: Briefing,
  rows: readonly Row[],
  minerals: Iterable<Point>,
  broken?: ReadonlySet<number>,
  rubble?: readonly (Point & { type: string })[],
) {
  // Breached walls free cells. A collapsed bridge instead removes a route.
  if (broken) for (const k of broken) if (!blocked.delete(k)) blocked.add(k)
  for (const row of rows) {
    if (row.combat?.lifted || b.units[row.type]!.movement === 'air') continue
    const next = row.combat?.moving
    if (next) blocked.add(next.y * b.width + next.x)
    const size = b.products[row.type]!
    for (let y = row.y; y < row.y + size.height; y++)
      for (let x = row.x; x < row.x + size.width; x++) blocked.add(y * b.width + x)
  }
  for (const p of minerals) blocked.add(p.y * b.width + p.x)
  if (rubble)
    for (const p of rubble)
      for (const tile of footprint(p, b.products[p.type]!)) blocked.add(tile.y * b.width + tile.x)
  return blocked
}
