import { check, identifier, integer, record } from '../packages/contracts/data.js'
import { defaultColors } from './bridge.js'
import type { Point } from '../modules/tactics/api.js'
import type { SeatSettings } from './network.js'

// Maps use one-based palette and spawn numbers, matching the editor.
// A missing field is free. Team zero explicitly forbids an alliance.
export interface SeatRule {
  /** Reserved controller. Never a human seat or a general-purpose opponent. */
  bot?: string
  country?: string
  color?: number
  team?: number
  position?: number
}
export interface LobbyRules {
  balancedTeams?: boolean
  fixedMode?: string
  /** The scenario supplies its own initial forces, economy and technologies. */
  preset?: boolean
  requires?: string[]
  hint?: string
  countryHints?: Record<string, string>
  minPlayers?: number
  maxPlayers?: number
  disableBots?: boolean
  seats?: SeatRule[]
}
export const teamLimit = 8
export function validateLobby(raw: unknown, starts: number): asserts raw is LobbyRules {
  check(
    record(raw) &&
      Object.keys(raw).every((k) =>
        [
          'minPlayers',
          'maxPlayers',
          'disableBots',
          'seats',
          'balancedTeams',
          'requires',
          'hint',
          'countryHints',
          'fixedMode',
          'preset',
        ].includes(k),
      ),
    'INVALID_LOBBY',
  )
  const max = integer(raw.maxPlayers ?? starts, 'maxPlayers', 1, Math.min(16, starts))
  integer(raw.minPlayers ?? 1, 'minPlayers', 1, max)
  check(raw.disableBots === undefined || typeof raw.disableBots === 'boolean', 'INVALID_BOT_FLAG')
  check(raw.balancedTeams === undefined || typeof raw.balancedTeams === 'boolean', 'INVALID_TEAM_FLAG')
  check(
    raw.hint === undefined || (typeof raw.hint === 'string' && raw.hint.length <= 512),
    'INVALID_MAP_HINT',
  )
  if (raw.countryHints !== undefined) {
    check(record(raw.countryHints) && Object.keys(raw.countryHints).length <= 64, 'INVALID_MAP_HINT')
    for (const [id, hint] of Object.entries(raw.countryHints)) {
      identifier(id, 'country')
      check(typeof hint === 'string' && hint.length <= 256, 'INVALID_MAP_HINT')
    }
  }
  if (raw.requires !== undefined) {
    check(Array.isArray(raw.requires) && raw.requires.length <= 64, 'INVALID_REQUIRED_MODS')
    for (const id of raw.requires) identifier(id)
  }
  if (raw.fixedMode !== undefined) identifier(raw.fixedMode)
  check(raw.preset === undefined || typeof raw.preset === 'boolean', 'INVALID_PRESET')
  const rules = raw.seats ?? []
  check(Array.isArray(rules) && rules.length <= max, 'INVALID_SEATS')
  const positions = new Set<number>(),
    colors = new Set<number>()
  for (const seat of rules) {
    check(
      record(seat) &&
        Object.keys(seat).every((k) => ['country', 'color', 'team', 'position', 'bot'].includes(k)),
      'INVALID_SEAT',
    )
    if (seat.country !== undefined) identifier(seat.country, 'country')
    if (seat.bot !== undefined)
      check(
        !['open', 'closed', 'manual', 'human', 'bot'].includes(identifier(seat.bot)),
        'INVALID_CONTROLLER',
      )
    if (seat.team !== undefined) integer(seat.team, 'team', 0, teamLimit)
    if (seat.position !== undefined) {
      const pos = integer(seat.position, 'position', 1, starts)
      check(!positions.has(pos), 'POSITION_CONFLICT')
      positions.add(pos)
    }
    if (seat.color !== undefined) {
      const color = integer(seat.color, 'color', 1, defaultColors.length - 1)
      check(!colors.has(color), 'COLOR_CONFLICT')
      colors.add(color)
    }
  }
  if (raw.balancedTeams) {
    check(rules.length === max && rules.every((s) => s.team), 'MISSING_TEAM')
    check(
      balanced(
        raw as LobbyRules,
        rules.map((_, i) => i + 1),
      ),
      'UNBALANCED_TEAMS',
    )
    check(new Set(rules.map((s) => s.team)).size >= 2, 'MISSING_TEAM')
  }
}

// Lobby numbers are physical (one-based), even after vacancies are removed.
export function balanced(lobby: LobbyRules | undefined, ids: readonly number[]) {
  if (!lobby?.balancedTeams) return true
  const teams = new Map(lobby.seats!.map((s) => [s.team, 0]))
  for (const id of ids) {
    const team = lobby.seats![id - 1]?.team
    if (!team) return false
    teams.set(team, teams.get(team)! + 1)
  }
  return new Set(teams.values()).size === 1
}

export function allowedController(lobby: LobbyRules | undefined, id: number, controller: string) {
  const fixed = lobby?.seats?.[id - 1]?.bot
  return fixed ? fixed === controller : !lobby?.seats?.some((s) => s.bot === controller)
}

export function seatLimit(entry: { players: number; lobby?: LobbyRules }) {
  return entry.lobby?.maxPlayers ?? entry.players
}
export function lockedSeat(rule?: SeatRule): Partial<SeatSettings> {
  return {
    ...(rule?.country ? { country: rule.country } : {}),
    ...(rule?.team !== undefined ? { team: rule.team } : {}),
    ...(rule?.position ? { position: rule.position - 1 } : {}),
    ...(rule?.color ? { color: defaultColors[rule.color]! } : {}),
  }
}

// Draw a few ordinary legal layouts and prefer the most compact teams.
// Keep a quarter of the original draws untouched, including distant allies.
// A separate stream leaves teams, colours and countries exactly as rolled.
export function alliedStarts(
  positions: readonly number[],
  teams: readonly number[],
  random: readonly boolean[],
  starts: readonly Point[],
  seed: number,
  problemSlot = 0,
): number[] {
  let best = positions.slice()
  if (!random.some(Boolean) || !teams.some((t, i) => t > 0 && teams.indexOf(t) < i)) return best
  const fixed = new Set(positions.filter((_, i) => !random[i]))
  const pool = starts
    .map((_, i) => i)
    .filter((i) => !fixed.has(i) && (i !== problemSlot - 1 || positions.length === starts.length))
  if (pool.length < 2 || positions.some((p) => !starts[p])) return best
  let state = (seed ^ 0x93ac2f57) >>> 0
  function draw() {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state / 4294967296
  }
  // Mix even neighbouring seeds before deciding whether to keep the roll.
  draw()
  draw()
  if (draw() < 0.25) return best
  const score = (layout: readonly number[]) => {
    let total = 0
    for (const [i, slot] of layout.entries()) {
      const team = teams[i]
      if (!team) continue
      const a = starts[slot]!
      let sum = 0,
        count = 0,
        friend = Infinity,
        enemy = Infinity
      for (const [j, other] of layout.entries()) {
        if (i === j) continue
        const b = starts[other]!
        const d = (a.x - b.x) ** 2 + (a.y - b.y) ** 2
        if (teams[j] === team) {
          sum += d
          count++
          friend = Math.min(friend, d)
        } else enemy = Math.min(enemy, d)
      }
      if (count) total += sum / count + Math.max(0, friend - enemy)
    }
    return total
  }
  let value = score(best)
  for (let attempt = 0; attempt < 5; attempt++) {
    const available = pool.slice()
    const candidate = positions.map((p, i) =>
      random[i] ? available.splice(Math.floor(draw() * available.length), 1)[0]! : p,
    )
    const next = score(candidate)
    if (next < value) {
      value = next
      best = candidate
    }
  }
  return best
}

// Random choices stay in the room. The resolved roster is recorded in the
// launch so reconnecting, saving and replaying never repeat a random draw.
export function resolveSeats(
  seats: readonly SeatSettings[],
  entry: { players: number; problemSlot?: number; lobby?: LobbyRules; starts?: readonly Point[] },
  countries: Readonly<Record<string, string>>,
  seed: number,
  ids?: readonly number[],
): SeatSettings[] {
  if (entry.lobby) validateLobby(entry.lobby, entry.players)
  const count = seats.length
  check(count >= (entry.lobby?.minPlayers ?? 1) && count <= seatLimit(entry), 'INVALID_PLAYERS')
  check(!ids || (ids.length === count && new Set(ids).size === count), 'INVALID_SEATS')
  const occupied = ids ?? seats.map((_, i) => i + 1)
  check(!entry.lobby?.seats?.some((s, i) => s.bot && !occupied.includes(i + 1)), 'REQUIRED_BOT')
  check(balanced(entry.lobby, occupied), 'UNBALANCED_TEAMS')
  let state = seed >>> 0
  function pick<T>(pool: T[]) {
    check(pool.length, 'NO_RANDOM_CHOICE')
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return pool.splice(Math.floor((state / 4294967296) * pool.length), 1)[0]!
  }
  const used = new Set<number>(),
    tints = new Set<string>()
  for (const [i, seat] of seats.entries()) {
    const n = integer(ids?.[i] ?? i + 1, 'seat', 1, seatLimit(entry))
    const lock = lockedSeat(entry.lobby?.seats?.[n - 1])
    for (const k of Object.keys(lock) as (keyof SeatSettings)[])
      check(lock[k] === seat[k], 'MAP_SEAT_LOCKED')
    if (seat.position !== -1) {
      integer(seat.position, 'position', 0, entry.players - 1)
      check(!used.has(seat.position), 'POSITION_CONFLICT')
      used.add(seat.position)
    }
    if (seat.color !== '?') {
      check(/^#[a-f0-9]{6}$/i.test(seat.color) && !tints.has(seat.color.toLowerCase()), 'INVALID_COLORS')
      tints.add(seat.color.toLowerCase())
    }
    integer(seat.team, 'team', -1, teamLimit)
  }
  const free = Array.from({ length: entry.players }, (_, i) => i).filter((i) => !used.has(i))
  const bad = free.indexOf((entry.problemSlot ?? 0) - 1)
  if (bad >= 0 && entry.players > count) free.splice(bad, 1)
  const palette = defaultColors.slice(1).filter((v) => !tints.has(v))
  const names = Object.keys(countries)
  const teams = Array.from({ length: Math.min(teamLimit, count) }, (_, i) => i + 1)
  const result = seats.map((s) => ({
    position: s.position === -1 ? pick(free) : s.position,
    color: s.color === '?' ? pick(palette) : s.color,
    team: s.team === -1 ? pick(teams.slice()) : s.team,
    country: ['?', '?allies', '?soviet'].includes(s.country)
      ? pick(names.filter((k) => s.country === '?' || countries[k] === s.country.slice(1)))
      : identifier(s.country, 'country'),
  }))
  // Random teams must not accidentally turn a skirmish into solo practice.
  if (count > 1 && result.every((s) => s.team === result[0]!.team)) {
    const i = seats.findLastIndex((s) => s.team === -1)
    if (i >= 0) result[i]!.team = pick(teams.filter((t) => t !== result[0]!.team))
  }
  if (entry.starts && entry.starts.length === entry.players) {
    const positions = alliedStarts(
      result.map((s) => s.position),
      result.map((s) => s.team),
      seats.map((s) => s.position === -1),
      entry.starts,
      seed,
      entry.problemSlot,
    )
    for (const [i, p] of positions.entries()) result[i]!.position = p
  }
  return result
}
