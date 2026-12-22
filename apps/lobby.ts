import { check, identifier, integer, record } from '../packages/contracts/data.js'
import { defaultColors } from './bridge.js'
import type { SeatSettings } from './network.js'

// Maps use one-based palette and spawn numbers, matching the editor.
// A missing field is free. Team zero explicitly forbids an alliance.
export interface SeatRule {
  country?: string
  color?: number
  team?: number
  position?: number
}
export interface LobbyRules {
  minPlayers?: number
  maxPlayers?: number
  disableBots?: boolean
  seats?: SeatRule[]
}
export const teamLimit = 8
export function validateLobby(raw: unknown, starts: number): asserts raw is LobbyRules {
  check(
    record(raw) &&
      Object.keys(raw).every((k) => ['minPlayers', 'maxPlayers', 'disableBots', 'seats'].includes(k)),
    'INVALID_LOBBY',
  )
  const max = integer(raw.maxPlayers ?? starts, 'maxPlayers', 1, Math.min(16, starts))
  integer(raw.minPlayers ?? 1, 'minPlayers', 1, max)
  check(raw.disableBots === undefined || typeof raw.disableBots === 'boolean', 'INVALID_BOT_FLAG')
  const rules = raw.seats ?? []
  check(Array.isArray(rules) && rules.length <= max, 'INVALID_SEATS')
  const positions = new Set<number>(),
    colors = new Set<number>()
  for (const seat of rules) {
    check(
      record(seat) &&
        Object.keys(seat).every((k) => ['country', 'color', 'team', 'position'].includes(k)),
      'INVALID_SEAT',
    )
    if (seat.country !== undefined) identifier(seat.country, 'country')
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

// Random choices stay in the room. The resolved roster is recorded in the
// launch so reconnecting, saving and replaying never repeat a random draw.
export function resolveSeats(
  seats: readonly SeatSettings[],
  entry: { players: number; problemSlot?: number; lobby?: LobbyRules },
  countries: Readonly<Record<string, string>>,
  seed: number,
  ids?: readonly number[],
): SeatSettings[] {
  if (entry.lobby) validateLobby(entry.lobby, entry.players)
  const count = seats.length
  check(count >= (entry.lobby?.minPlayers ?? 1) && count <= seatLimit(entry), 'INVALID_PLAYERS')
  check(!ids || (ids.length === count && new Set(ids).size === count), 'INVALID_SEATS')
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
  return seats.map((s) => ({
    position: s.position === -1 ? pick(free) : s.position,
    color: s.color === '?' ? pick(palette) : s.color,
    team: s.team === -1 ? pick(teams.slice()) : s.team,
    country: ['?', '?allies', '?soviet'].includes(s.country)
      ? pick(names.filter((k) => s.country === '?' || countries[k] === s.country.slice(1)))
      : identifier(s.country, 'country'),
  }))
}
