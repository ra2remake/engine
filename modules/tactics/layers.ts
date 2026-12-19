import type { Point, ReadRules } from './model.js'

// Route keys reserve the second plane for land below a raised deck.
// Ordinary map features (ore, fog, bridge damage) retain a single XY index.
export function routeKey(width: number, height: number, p: Point) {
  return p.x + (p.y + (p.under ? height : 0)) * width
}
export function routePoint(width: number, height: number, k: number): Point {
  const y = Math.floor(k / width)
  return y < height ? { x: k % width, y } : { x: k % width, y: y - height, under: true }
}
type Bases = NonNullable<NonNullable<ReadRules['map']['match']>['underDeck']>
export function passages(
  tiles: readonly string[],
  levels: readonly string[] | undefined,
  bases: Bases | undefined,
  movement: string,
  terrain: ReadRules['terrain'],
) {
  const result = new Map<number, string>()
  if (!levels || !bases || movement === 'air') return result
  const width = tiles[0]!.length
  for (const [key, value] of Object.entries(bases)) {
    const k = Number(key),
      x = k % width,
      y = Math.floor(k / width)
    if (tiles[y]?.[x] !== 'j' || !terrain[value[0]!]?.[movement] || !terrain[value[0]!]?.foot) continue
    if (parseInt(levels[y]![x]!, 32) - parseInt(value[1]!, 32) >= 3) result.set(k, value)
  }
  return result
}
// On a padded search grid the elevation uniquely identifies the neighbouring
// plane. The two surfaces differ by >=3 while one step can climb at most 1.
export function adjacent(k: number, offset: number, plane: number, levels: Uint8Array) {
  const j = (k < plane ? k : k - plane) + offset
  if (Math.abs(levels[k]! - levels[j]!) <= 1) return j
  return j + plane
}
