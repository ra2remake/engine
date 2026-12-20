// Wire data for the local content host. No DOM, file IO or running match.
import type { Point } from '../modules/tactics/api.js'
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
  sourceId?: string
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
