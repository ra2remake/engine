// Wire data for the local content host. No DOM, file IO or running match.
import type { Point } from '../modules/tactics/api.js'
export const defaultColors = [
  '#c2c2c2',
  '#4b9bff',
  '#fd4143',
  '#dc82ff',
  '#ffc832',
  '#67d574',
  '#35d6ce',
  '#f98d53',
  '#ff70b7',
  '#3645de',
  '#aa2038',
  '#b5f035',
  '#00845f',
  '#a16932',
  '#62eaff',
  '#9835ce',
  '#ed1697',
]
export interface BotType {
  owner: string
  folder: string
  id: string
  label: string
  hint?: string
  preferred: boolean
  program?: import('../packages/contracts/data.js').Fields
}
export type MatchMode = string
export function modesOf(entry: Pick<MapEntry, 'modes' | 'oil' | 'rush'>): MatchMode[] {
  return entry.modes ?? (entry.oil ? ['megawealth'] : entry.rush ? ['duel'] : ['standard'])
}
export interface MapEntry {
  hash: string
  path: string
  origin: 'mix' | 'multi' | 'mission'
  name: string
  title: string
  theater: string
  width: number
  height: number
  players: number
  ore: number
  structures: number
  modes?: MatchMode[]
  modeTags?: string[]
  sourcePack?: string
  additionalProviders?: string[]
  userMap?: boolean
  checksum?: string
  lobby?: import('./lobby.js').LobbyRules
  controllers?: import('../packages/contracts/data.js').Fields
  mapMod?: string
  variant?: 'paired'
  rush?: boolean
  triggerCount?: number
  ambientOnly?: boolean
  oil?: number
  problemSlot?: number
  warnings: string[]
  status: 'campaign' | 'coop' | 'custom' | 'standard' | 'no-economy' | 'unsupported'
}

export interface MapObject extends Point {
  /** Authored INI name when the object needs a portable MOD identifier. */
  nativeType?: string
  sourceId?: string
  veterancy?: number
  direction?: number
  subcell?: number
  mission?: 'Guard' | 'Area Guard' | 'Sleep' | 'Move'
  ignoreGrant?: boolean
  neutral?: string
  slot?: number
  type: string
  hp: number
  tag?: string
}
export interface Field extends Point {
  kind: 'ore' | 'gem'
  amount: number
}
export type LocalNames = Record<'en' | 'zh-CN' | 'zh-TW', string>
export type Entry = Omit<MapEntry, 'path' | 'warnings' | 'structures'> & {
  names?: Partial<LocalNames>
  partialScript?: boolean
}
