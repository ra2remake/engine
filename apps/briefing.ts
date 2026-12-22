import type { Row, Point, ReadRules } from '../modules/tactics/api.js'
import { nearestBridge, terrainSpeed, footprint, siteClear, withinBase } from '../modules/tactics/api.js'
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
    guns: rules.weapons,
    weapons: strategy?.weapons ?? empty,
    obstacles: Object.keys(match?.obstacles ?? empty).map(Number),
    teams: match?.teams ?? empty,
    allyBase: match?.allyBase !== false,
    refund: strategy?.refund ?? 50,
    bridgeStrength: strategy?.bridgeStrength ?? 0,
    bridges: match?.bridges ?? empty,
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
) {
  const cell = at.y * rules.map.width + at.x
  const base = broken.has(cell) && rules.map.match?.underDeck?.[cell]
  if (base) return !!rules.terrain[base[0]!]?.[movement]
  if (!terrainSpeed(rules, movement, at)) return false
  if (movement === 'air') return true
  const { width, match } = rules.map
  const k = at.y * width + at.x
  return !(broken.has(k) ? match!.bridges[k] : match!.obstacles[k])
}
export function canPlace(
  b: Briefing,
  rows: readonly Row[],
  player: number,
  type: string,
  at: Point,
  blocked: Set<number>,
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
  const blocked = new Set<number>(b.obstacles)
  // Breached walls free cells. A collapsed bridge instead removes a route.
  if (broken) for (const k of broken) if (!blocked.delete(k)) blocked.add(k)
  for (const row of rows) {
    if (row.combat?.lifted || b.units[row.type]!.movement === 'air') continue
    const next = row.combat?.moving
    if (next) blocked.add(next.y * b.width + next.x)
    const size = b.products[row.type]!
    if (size.width === 1 && size.height === 1) blocked.add(row.y * b.width + row.x)
    else for (const p of footprint(row, size)) blocked.add(p.y * b.width + p.x)
  }
  for (const p of minerals) blocked.add(p.y * b.width + p.x)
  if (rubble)
    for (const p of rubble)
      for (const tile of footprint(p, b.products[p.type]!)) blocked.add(tile.y * b.width + tile.x)
  return blocked
}
