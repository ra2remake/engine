import { check, digest, freeze, identifier, integer, record } from '../packages/contracts/data.js'
import type { Json } from '../packages/contracts/data.js'
import { compareCommands, MAX_BATCH_COMMANDS, validateCommand } from '../packages/contracts/commands.js'
import type { CommittedBatch, Command } from '../packages/contracts/protocol.js'
import { packFile, packSnapshot, unpackFile, MAX_FILE_BYTES } from '../packages/persistence/index.js'
import type { FileKind } from '../packages/persistence/index.js'
import type { ContentLock } from '../packages/content/index.js'
import type { SparseStream } from '../packages/input/replay.js'
import { ReplayInput } from '../packages/input/replay.js'
import type { Match } from './play.js'
import type { Entry } from './bridge.js'
import { defaultPlan } from './mods.js'
import type { Catalog } from './mods.js'
export { MAX_FILE_BYTES }

export interface Launch {
  map: Pick<Entry, 'hash' | 'name' | 'title'>
  enabled: string[]
  options: Record<string, string>
  colors: string[]
}
const fields = [
  'seatIds',
  'teams',
  'sides',
  'slots',
  'yr',
  'rules',
  'units',
  'credits',
  'tech',
  'crates',
  'cratePlayers',
  'computerPlayers',
  'fog',
  'explored',
  'redeploy',
  'alwaysRadar',
  'invincibleTech',
  'mode',
  'solidBridges',
  'noHuts',
  'allyBase',
  'multiEngineer',
  'yardStart',
  'initialSpeed',
  'autoRepair',
  'short',
  'super',
]
export function describe(
  entry: Launch['map'],
  enabled: readonly string[],
  params: URLSearchParams,
  colors: readonly string[] = [],
): Launch {
  const { hash, name, title } = entry
  return {
    map: { hash, name, title },
    enabled: [...enabled],
    options: Object.fromEntries(fields.filter((k) => params.has(k)).map((k) => [k, params.get(k)!])),
    colors: [...colors],
  }
}

export type Snapshot = ReturnType<Match['capture']>
export type Mark = { tick: number; hash: string }
type Continuation = { kind: 'save'; pending: CommittedBatch; brains: Json[]; revision: number }
type Film = { kind: 'replay'; input: SparseStream; checks: Mark[]; finalHash: string }
export interface MatchManifest {
  gameId: string
  roomId: string
  seats: import('./network.js').RoomSeat[]
}
type RecordBody = {
  competition?: MatchManifest
  launch: Launch
  lock: ContentLock
  snapshot: Snapshot
  end: number
  auto: boolean
  bots: string[]
  notes: Json
  tickRate: number
} & (Continuation | Film)
export type RecordData = RecordBody & { startHash: string }
export interface Archive {
  competition?: MatchManifest
  kind: FileKind
  launch: Launch
  seed: number
  auto: boolean
  bots: string[]
  first: number
  end: number
  tickRate: number
}
const checked = new WeakMap<Archive, RecordData>()
const hash = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const unique = (ids: unknown): ids is string[] =>
  Array.isArray(ids) && new Set(ids).size === ids.length && ids.every((id) => !!identifier(id))

function validateLaunch(data: RecordBody) {
  const { launch, lock, bots, auto } = data
  check(
    record(launch) &&
      record(launch.map) &&
      hash(launch.map.hash) &&
      typeof launch.map.name === 'string' &&
      typeof launch.map.title === 'string' &&
      unique(launch.enabled) &&
      record(launch.options) &&
      Object.entries(launch.options).every(
        ([k, v]) => fields.includes(k) && typeof v === 'string' && v.length <= 1024,
      ),
    'INVALID_LAUNCH',
  )
  check(Array.isArray(bots), 'INVALID_CONTROLLERS')
  const count = integer(bots.length, 'players', 1, 16)
  const extra = data.competition
  if (extra !== undefined)
    check(
      data.kind === 'replay' &&
        record(extra) &&
        typeof extra.gameId === 'string' &&
        typeof extra.roomId === 'string' &&
        Array.isArray(extra.seats) &&
        extra.seats.length === count &&
        extra.seats.every(
          (s, i) =>
            record(s) &&
            s.player === i + 1 &&
            (s.bot ?? 'manual') === bots[i] &&
            (!s.identity ||
              (typeof s.identity.nickname === 'string' && typeof s.identity.username === 'string')) &&
            (!s.selection ||
              (s.selection.controllerId === s.bot &&
                typeof s.selection.label === 'string' &&
                hash(s.selection.version))),
        ),
      'INVALID_MATCH_MANIFEST',
    )
  if (launch.options.seatIds !== undefined) {
    const ids = launch.options.seatIds.split(',').map(Number)
    check(ids.length === count && new Set(ids).size === count, 'INVALID_SEATS')
    for (const id of ids) integer(id, 'seat', 1, 16)
  }
  const countries = launch.options.sides?.split(',')
  if (countries) {
    check(countries.length === count, 'INVALID_SLOT_COUNT')
    countries.forEach((id) => identifier(id, 'country'))
  }
  for (const key of ['teams', 'slots']) {
    const slots = (launch.options[key] ?? '').split(',').filter(Boolean)
    check(!slots.length || slots.length === count, 'INVALID_SLOT_COUNT')
    for (const slot of slots) integer(Number(slot), 'slot', 0, key === 'teams' ? 8 : 15)
  }
  check(
    Array.isArray(launch.colors) &&
      (!launch.colors.length || launch.colors.length === count + 1) &&
      launch.colors.every((c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)),
    'INVALID_COLORS',
  )
  check(typeof auto === 'boolean' && bots.every((b) => !!identifier(b, 'bot')), 'INVALID_CONTROLLERS')
  check(
    record(lock) &&
      record(lock.map) &&
      hash(lock.map.digest) &&
      hash(lock.simulationHash) &&
      hash(lock.presentationHash) &&
      Array.isArray(lock.packages) &&
      lock.packages.every(
        (p) => record(p) && identifier(p.id) && typeof p.version === 'string' && hash(p.digest),
      ),
    'INVALID_CONTENT_LOCK',
  )
  integer(data.tickRate, 'tickRate', 1, 1000)
  return count
}
function validateInputs(data: RecordData) {
  const state = data.snapshot.state
  check(record(state.sequence), 'INVALID_SEQUENCE')
  for (const id of state.players) integer(state.sequence[id], 'sequence')
  const sequence = { ...state.sequence }
  function batch(packet: CommittedBatch) {
    check(record(packet), 'INVALID_BATCH')
    const { tick, commands } = packet
    check(Array.isArray(commands) && commands.length <= MAX_BATCH_COMMANDS, 'BATCH_LIMIT')
    let previous: Command | undefined
    for (const c of commands) {
      validateCommand(c)
      check(c.tick === tick && state.players.includes(c.playerId), 'WRONG_TICK_OR_PLAYER')
      check(!previous || compareCommands(previous, c) < 0, 'UNSORTED_BATCH')
      check(c.sequence === sequence[c.playerId]! + 1, 'SEQUENCE_GAP')
      sequence[c.playerId] = c.sequence
      previous = c
    }
  }
  const first = integer(state.nextTick, 'first')
  integer(data.end, 'end', first)
  if (data.kind === 'save') {
    integer(data.revision, 'revision', 1)
    check(
      data.end === first &&
        !state.outcome &&
        Array.isArray(data.brains) &&
        data.brains.length === state.players.length,
      'INVALID_CONTINUATION',
    )
    check(data.pending?.tick === first, 'INVALID_PENDING')
    batch(data.pending)
    return
  }
  check(
    hash(data.finalHash) &&
      Array.isArray(data.checks) &&
      record(data.input) &&
      Array.isArray(data.input.runs),
    'INVALID_REPLAY',
  )
  let last = first
  for (const mark of data.checks) {
    check(record(mark), 'INVALID_CHECKPOINT')
    integer(mark.tick, 'checkpoint', last + 1, data.end)
    check(
      hash(mark.hash) && (mark.tick !== data.end || mark.hash === data.finalHash),
      'INVALID_CHECKPOINT',
    )
    last = mark.tick
  }
  for (const run of data.input.runs) {
    check(record(run), 'INVALID_REPLAY_RUNS')
    batch(run.batch)
  }
  // This validates the complete interval before an active match may be replaced.
  return new ReplayInput(first, data.end, data.input)
}
export function writeRecord(data: RecordBody & { startHash?: string }) {
  validateLaunch(data)
  return 'startHash' in data ? packFile(data.kind, data) : packSnapshot(data.kind, data)
}
export function readRecord(text: string): Archive {
  const file = unpackFile(text)
  const data = file.data as RecordData
  check(record(data) && data.kind === file.kind, 'INVALID_FILE_BODY')
  const count = validateLaunch(data)
  const snap = data.snapshot
  check(
    record(snap) &&
      Number.isSafeInteger(snap.protocol) &&
      hash(snap.simulationHash) &&
      record(snap.state) &&
      record(snap.state.random) &&
      Array.isArray(snap.state.players) &&
      snap.state.players.length === count &&
      snap.state.players.every((n, i) => n === i + 1) &&
      hash(data.startHash) &&
      digest(snap) === data.startHash,
    'SNAPSHOT_MISMATCH',
  )
  const source = validateInputs(data)
  const summary: Archive = {
    kind: data.kind,
    launch: data.launch,
    ...(data.competition ? { competition: data.competition } : {}),
    first: snap.state.nextTick,
    end: data.end,
    seed: integer(snap.state.random.seed, 'seed', 0, 0xffffffff),
    auto: data.auto,
    bots: data.bots,
    tickRate: data.tickRate,
  }
  freeze(data)
  freeze(summary)
  checked.set(summary, data)
  if (source) inputs.set(summary, source)
  return summary
}
const inputs = new WeakMap<Archive, ReplayInput>()
export function openRecord(summary: Archive) {
  const data = checked.get(summary)
  check(data, 'UNVERIFIED_FILE')
  return { data, source: inputs.get(summary) }
}
// Reconstruct the recorded selection in a temporary plan. Neither a path
// nor an executable mod can be supplied by a file.
export function resolveRecord<T extends Pick<Entry, 'hash' | 'name'>>(
  summary: Archive,
  maps: readonly T[],
  list: Catalog,
) {
  const { launch, lock } = openRecord(summary).data
  const entry = maps.find((e) => e.hash === launch.map.hash)
  check(
    entry,
    (maps.some((e) => e.name === launch.map.name) ? 'MAP_DIGEST_MISMATCH ' : 'MAP_MISSING ') +
      launch.map.name +
      ' ' +
      launch.map.hash,
  )
  const required = new Set(lock.packages.map((p) => p.id))
  const missing = launch.enabled.filter((id) => !list.has(id) && required.has(id))
  check(!missing.length, 'MOD_MISSING ' + missing.join(', '))
  const enabled = launch.enabled.filter((id) => list.has(id))
  const plan = defaultPlan(list, { order: enabled, enabled })
  const params = new URLSearchParams(launch.options)
  params.set('map', entry.hash)
  return { entry, plan, params }
}
