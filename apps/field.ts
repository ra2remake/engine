import type { Fields } from '../packages/contracts/data.js'
import type { Point } from '../modules/tactics/api.js'
import type { Field, MapObject } from '../apps/bridge.js'
type Ini = Map<string, Record<string, string>>
export type MapRule = { table: string; id?: string; instance?: string; when?: string; value: Fields }
export interface Battlefield {
  tiles: string[]
  levels: string[]
  underDeck?: Record<number, string>
  radiation?: Fields
  starts: Point[]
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
