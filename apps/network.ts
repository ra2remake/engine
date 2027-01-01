// The only wire contract shared by hosts, adapters and front ends.
// Clients never select a command's player, simulation tick or sequence.
import type { Pack, LockedPackage } from '../packages/content/index.js'
import { digest, type Fields, type Json } from '../packages/contracts/data.js'
import type { PlayerIntent } from '../packages/contracts/protocol.js'
import type { View, Delta } from '../packages/output/index.js'
import type { Row, Info, Signal, EconomyView } from '../modules/tactics/observation.js'
import type { Lane, BuildJob } from '../modules/tactics/strategy.js'
import type { BotPlugin } from './local-match.js'
import type { BotType, MapEntry } from './bridge.js'
import type { Launch } from './records.js'

export const networkVersion = 5
export const maxInputBatch = 128
export const maxClientMessageLength = 65536
export const spectatorLimit = 20
export type SpectatorMode = 'off' | 'follow' | 'all'
export type DefeatMode = 'team' | 'all'
export function defeatViews(
  players: readonly number[],
  teams: Readonly<Record<number, number>>,
  player: number,
  mode: DefeatMode,
) {
  return mode === 'all'
    ? [0, ...players]
    : players.filter((n) => n === player || (!!teams[player] && teams[n] === teams[player]))
}
export interface Policies {
  spectators: SpectatorMode
  defeated: DefeatMode
  publicReplay: boolean
}
export interface SeatSettings {
  country: string
  color: string
  team: number
  position: number
}
export interface Audience {
  user: string
  progress: number
}
export interface ViewGrant {
  // Zero denotes a separate all-vision projection, never a playable army.
  focus: number
  choices: number[]
  readOnly: boolean
}
export const defaultPort = 3021
export type ModRef = LockedPackage
export function modRef(pack: Pack, network: unknown = 0): ModRef {
  const { presentation: _, ...rules } = pack
  return { id: pack.id, version: pack.version, digest: digest({ rules, network }) }
}
export function missingMods(required: readonly ModRef[], available: readonly ModRef[]) {
  const installed = new Map(available.map((p) => [p.id, p]))
  return required
    .filter((p) => {
      const local = installed.get(p.id)
      return !local || local.version !== p.version || local.digest !== p.digest
    })
    .map((p) => p.id)
}
export interface Inventory {
  mods: ModRef[]
  maps: string[]
}
export interface CreateRoom {
  name: string
  map: string
  enabled: string[]
  seed: number
  colors: string[]
  slots: string[] // 'open', 'closed' or an active MOD's controller ID
  policies?: Policies
  seat: number
  /** Original seat numbers for a server-compacted game or its save. */
  seatIds?: number[]
  settings: Record<string, Fields>
}
export interface Competitor {
  username: string
  nickname: string
}
export interface CompetitionBot {
  controllerId: string
  botId: string
  version: string
  api: string
  label: string
  author: Competitor
}
export interface Credentials {
  seatTicket?: string
  invitation?: { ticket: string; gameId: string; roomId: string; parentOrigin: string; focus: number }
}
export interface Extensions {
  version: 1
  identities: boolean
  provider?: string
  providerSaves?: false
  spectator?: string
}
export interface RoomSeat extends SeatSettings {
  seat?: number
  entryId?: string
  identity?: Competitor
  selection?: CompetitionBot
  closed?: boolean
  confirmed?: boolean
  progress?: number
  defeated?: boolean
  player: number
  bot?: string
  user?: string
  connected?: boolean
  ready?: boolean
}
export function seatName(seats: readonly RoomSeat[], player: number) {
  const seat = seats[player - 1]
  if (!seat?.identity) return seat?.selection?.label ?? seat?.user
  const name = seat.identity.nickname || seat.identity.username
  const duplicate = seats.some(
    (s) => s !== seat && s.identity && (s.identity.nickname || s.identity.username) === name,
  )
  return duplicate ? name + '（' + seat.identity.username + '）' : name
}
export interface Room {
  saveDisabled?: 'PRIVATE_MATCH_NO_SAVE' | 'BOT_SAVE_UNSUPPORTED'
  gameId?: string
  id: string
  name: string
  host: string
  revision: number
  policies: Policies
  audience: Audience[]
  seed: number
  phase: 'lobby' | 'confirming' | 'loading' | 'playing' | 'paused' | 'ended'
  mods: ModRef[]
  launch: Launch
  seats: RoomSeat[]
  bots: string[]
  restored?: number
}
export interface Chat {
  user: string
  text: string
  time: number
}
export interface ArchiveEntry {
  id: number
  kind: 'replay' | 'save'
  room: string
  map: string
  tick: number
  time: number
  automatic: boolean
  players?: string[]
}
export interface Beacon {
  id: number
  owner: number
  x: number
  y: number
  text: string
}
export type FieldMessage =
  | { type: 'beacon'; x: number; y: number; text: string }
  | { type: 'removeBeacon'; id: number }
  | { type: 'taunt'; clip: number }
export type ClientMessage =
  | (FieldMessage & { room: string })
  | ({ type: 'hello'; version: number; user: string } & Inventory & Credentials)
  | { type: 'catalog'; room: string; revision: number }
  | { type: 'create'; room: CreateRoom }
  | { type: 'join'; room: string; seat: number }
  | { type: 'configure'; room: CreateRoom; revision: number }
  | { type: 'watch'; room: string }
  | { type: 'seat'; seat: number }
  | { type: 'customize'; seat: number; settings: Partial<SeatSettings> }
  | { type: 'prepare'; ready: boolean; revision: number }
  | { type: 'confirm'; accept: boolean; revision: number }
  | { type: 'progress'; room: string; progress: number }
  | { type: 'focus'; room: string; player: number }
  | { type: 'search'; query: string; offset?: number }
  | { type: 'download'; id?: number }
  | { type: 'slot'; seat: number; controller: string }
  | { type: 'rooms' | 'leave' | 'start' | 'save' | 'history' }
  | { type: 'ready'; room: string; hash: string }
  | { type: 'chat'; text: string }
  | { type: 'input'; room: string; intent: PlayerIntent }
  | { type: 'inputs'; room: string; intents: PlayerIntent[] }
  | { type: 'mod'; room: string; mod: string; data: Json }
  | { type: 'restore' | 'replay'; id: number }
export type Start = {
  type: 'begin'
  room: Room
  player: number
  hash: string
  view: View<Row, Info>
  rate: number
  grant: ViewGrant
  beacons?: Beacon[]
}
// Non-overlapping edits, addressed in the previous authorized array. The
// inserted values are never global object IDs or simulation revisions.
export type Edit<T> = [at: number, remove: number, ...insert: T[]]
type Own = NonNullable<Row['own']>
export type RowChange = Pick<Row, 'id'> &
  Partial<Omit<Row, 'combat' | 'own'>> & {
    combat?: Partial<NonNullable<Row['combat']>>
    own?: Partial<Omit<Own, 'status'>> & { status?: Partial<NonNullable<Own['status']>> }
  }
// The length identifies travel, x/y, or x/y with travel. These are
// differences from the same actor in the preceding authorized frame.
// An absent offset starts at (0,0). Losing an offset still sends a row.
export type MotionChange =
  | [id: number, travel: number]
  | [id: number, x: number, y: number]
  | [id: number, x: number, y: number, travel: number]
export type BridgeChange = [cell: number, damage: number | null]
export interface Frame {
  type: 'frame'
  baseTick: number
  nextTick: number
  rows: Delta<Row, Info>['rows']
  changed?: (RowChange | MotionChange)[]
  left: readonly number[]
  info: Partial<Info>
  economy?: Partial<NonNullable<Info['economy']>>
  removed?: string[]
  clearSeekers?: true
  visibleEdits?: Edit<number>[]
  blindEdits?: Edit<number>[]
  bridgeEdits?: BridgeChange[]
  fieldEdits?: Edit<EconomyView['fields'][number]>[]
  queueEdits?: Partial<Record<Lane, Edit<BuildJob>>>
  events: readonly Signal[]
}
export type ServerMessage =
  | { type: 'beacons'; points: Beacon[] }
  | { type: 'taunt'; player: number; clip: number }
  | ({
      type: 'welcome'
      extensions?: Extensions
      version: number
      user: string
      bots: Pick<BotType, 'owner' | 'id' | 'label' | 'preferred'>[]
    } & Inventory)
  | { type: 'catalog'; room: string; revision: number; bots: CompetitionBot[] }
  | { type: 'rooms'; rooms: Room[] }
  | { type: 'room'; room: Room }
  | { type: 'left'; reason: string }
  | ({ type: 'chat' } & Chat)
  | Start
  | { type: 'projection'; grant: ViewGrant; view: View<Row, Info> }
  | Frame
  | { type: 'results'; results: Info[] }
  | { type: 'error'; code: string; missing?: string[] }
  | { type: 'saved'; entry: ArchiveEntry }
  | { type: 'history'; entries: ArchiveEntry[] }
  | { type: 'replay'; data: string }
  | { type: 'download' | 'recording'; data: string; name: string }
  | { type: 'public'; entries: ArchiveEntry[]; query: string; offset: number; more: boolean }

// Only installed code can interpret namespaced settings/messages. A mod
// translates an extra input into a regular, seat-bound engine intent.
export interface NetworkMod {
  version: number
  input?: (data: Json) => PlayerIntent
  roster?: (setup: CreateRoom) => Omit<SeatSettings, 'color'>[]
  arrange?: (setup: CreateRoom, seats: SeatSettings[]) => void
  prepare?: (ctx: {
    setup: CreateRoom
    entry: MapEntry
    field: unknown
    packs: Pack[]
    bots: BotType[]
    loadBot: (folder: string) => Pick<BotPlugin, 'createBot'> | undefined
  }) => {
    packs: Pack[]
    id: string
    launch: Launch
    rate: number
    controllers?: BotPlugin
    bots: string[]
    resolvedSeats?: SeatSettings[]
  }
}
