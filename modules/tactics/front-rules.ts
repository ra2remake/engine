import { check, record, identifier, integer } from '../../packages/contracts/data.js'
import type { Board, Point } from './model.js'
import type { Strategy } from './strategy.js'

/** Map-defined lanes. Times use simulation ticks. All units reference the composed roster. */
export interface Front {
  bases: { owner: number; mirrored: boolean; routes: Point[][] }[]
  firstWave: number
  period: number
  waves: string[][]
  cap: number
  regen: number
  income: number
  bounty: number
  bonuses: Record<string, { income: number; credits: number; bounty: number }>
  tiers: { at: number; units: string[]; exclusive: Record<string, string[]> }[]
}

export function frontRules(
  raw: unknown,
  map: Board,
  strategy: Strategy,
  teams: Record<number, number>,
  point: (v: unknown) => Point,
): Front {
  check(record(raw), 'INVALID_FRONT')
  function array(v: unknown, max: number) {
    check(Array.isArray(v) && v.length && v.length <= max, 'INVALID_FRONT_LIST')
    return v as unknown[]
  }
  const countries = new Set(Object.values(strategy.sides).flatMap((side) => side.countries))
  function perCountry<T>(v: unknown, read: (row: unknown) => T): Record<string, T> {
    if (v === undefined) return {}
    check(record(v), 'INVALID_FRONT_COUNTRY')
    return Object.fromEntries(
      Object.entries(v).map(([id, value]) => {
        check(countries.has(id), 'INVALID_FRONT_COUNTRY ' + id)
        return [id, read(value)]
      }),
    )
  }
  const units = (v: unknown, max = 64) =>
    array(v, max).map((name) => {
      const id = identifier(name),
        d = strategy.products[id]
      check(
        d && (d.group === 'vehicle' || d.group === 'infantry') && d.tech >= 0,
        'INVALID_FRONT_UNIT ' + id,
      )
      return id
    })
  const seen = new Set<number>()
  const bases = array(raw.bases, 8).map((row) => {
    check(record(row), 'INVALID_FRONT_BASE')
    const owner = integer(row.owner, 'owner', 1, 16),
      team = teams[owner]
    check(
      team &&
        !seen.has(team) &&
        map.spawns.some((s) => s.owner === owner && strategy.products[s.type]?.group === 'structure'),
      'INVALID_FRONT_BASE',
    )
    seen.add(team)
    check(row.mirrored === undefined || typeof row.mirrored === 'boolean', 'INVALID_FRONT_ORIENTATION')
    return {
      owner,
      mirrored: row.mirrored === true,
      routes: array(row.routes, 8).map((path) => {
        const nodes = array(path, 32).map(point)
        check(
          nodes.length >= 2 && nodes.every((p) => map.tiles[p.y]![p.x] !== 'x'),
          'INVALID_FRONT_ROUTE',
        )
        return nodes
      }),
    }
  })
  check(bases.length >= 2 && map.players.every((id) => seen.has(teams[id]!)), 'INVALID_FRONT_TEAMS')
  let previous = -1
  const tiers = array(raw.tiers, 16).map((tier, i) => {
    check(record(tier), 'INVALID_FRONT_TIER')
    const at = integer(tier.at, 'unlock tick', previous + 1)
    check(i > 0 || at === 0, 'MISSING_START_TIER')
    previous = at
    return { at, units: units(tier.units), exclusive: perCountry(tier.exclusive, (row) => units(row)) }
  })
  return {
    bases,
    tiers,
    firstWave: integer(raw.firstWave, 'first wave'),
    period: integer(raw.period, 'wave period', 30),
    waves: array(raw.waves, 16).map((row) => units(row, 16)),
    cap: integer(raw.cap, 'army cap', 1, 256),
    regen: integer(raw.regen, 'building regeneration', 0, 1000),
    income: integer(raw.income, 'income', 0, 10000),
    bounty: integer(raw.bounty, 'bounty percent', 0, 100),
    bonuses: perCountry(raw.bonuses, (row) => {
      check(record(row), 'INVALID_FRONT_BONUS')
      return {
        income: integer(row.income ?? 0, 'income bonus', 0, 1000),
        credits: integer(row.credits ?? 0, 'starting bonus', 0, 10000),
        bounty: integer(row.bounty ?? 0, 'bounty bonus', 0, 100),
      }
    }),
  }
}
