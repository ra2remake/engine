import type { Fields } from '../packages/contracts/data.js'
import type { Point } from '../modules/tactics/api.js'
import type { Field, MapObject } from '../apps/bridge.js'
type Ini = Map<string, Record<string, string>>
export type MapRule = {
  table: string
  id?: string
  instance?: string
  when?: string
  value: Fields
  /** Native Speed needs the locomotor or projectile of the selected edition. */
  nativeSpeed?: number
}
export interface Battlefield {
  /** Declarative additions scoped to this map, applied after enabled MODs. */
  extension?: import('../packages/content/index.js').Pack
  lobby?: import('./lobby.js').LobbyRules
  /** Authored bases, unit waves and time-based production tiers. */
  front?: Fields
  zones?: Fields
  tiles: string[]
  levels: string[]
  brokenBridges?: number[]
  underDeck?: Record<number, string>
  bridgeScale?: Point
  radiation?: Fields
  starts: Point[]
  /** One-based Westwood overlay frame, converted to bales during placement. */
  fields: Field[]
  mines: Point[]
  obstacles: (Point & { type: string })[]
  structures: MapObject[]
  variants: Ini
  civilians: MapObject[]
  triggers: Fields
  /** Product overrides for programmatic map providers. */
  overrides?: Record<string, Fields>
  edits?: MapRule[]
  diplomacy?: Record<string, string | boolean>
  grants: Record<string, number>
  warnings: string[]
  grow: boolean
}
