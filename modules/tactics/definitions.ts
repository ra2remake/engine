import { parseStrategy, parseMatch } from './strategy-rules.js'
import { standardTriggers, battleTriggers, siteTriggers } from './triggers.js'
import type { TriggerRegistry } from './triggers.js'
import { check, compare, identifier, integer, record } from '../../packages/contracts/data.js'
import type { Fields } from '../../packages/contracts/data.js'
import type { Board, Point, Rules, Trigger, Unit, Weapon } from './model.js'
import { CELL } from './model.js'

function array(value: unknown, label: string): unknown[] {
  check(Array.isArray(value), 'EXPECTED_LIST ' + label)
  return value
}
function object(value: unknown, label: string) {
  check(record(value), 'EXPECTED_OBJECT ' + label)
  return value
}
function bool(v: unknown, otherwise = false) {
  if (v === undefined) return otherwise
  check(typeof v === 'boolean', 'EXPECTED_BOOLEAN')
  return v
}
function rows<T>(
  v: unknown,
  label: string,
  parse: (v: Record<string, unknown>, id: string) => T,
): Record<string, T> {
  const table = object(v, label)
  return Object.fromEntries(
    Object.keys(table)
      .sort(compare)
      .map((id) => {
        try {
          return [identifier(id), parse(object(table[id], id), id)]
        } catch (e) {
          throw Error(label + '/' + id + ' ' + String(e))
        }
      }),
  )
}
function weapon(d: Record<string, unknown>): Weapon {
  const mode = d.mode ?? 'damage'
  check(mode === 'damage' || mode === 'control', 'UNKNOWN_WEAPON_MODE')
  const verses = Object.fromEntries(
    Object.entries(object(d.verses, 'verses')).map(([k, v]) => [identifier(k), integer(v, k, 0, 10000)]),
  )
  const unlimited = bool(d.unlimited)
  check(mode === 'control' || !unlimited, 'INVALID_UNLIMITED')
  const speed = integer(d.speed ?? 0, 'projectile.speed', 0, 128 * CELL)
  const radius = integer(d.radius ?? 0, 'radius', 0, 64 * CELL)
  check(mode !== 'control' || (speed === 0 && radius === 0), 'CONTROL_REQUIRES_DIRECT_HIT')
  return {
    damage: integer(d.damage, 'damage', 1, 1000000),
    mode,
    unlimited,
    rof: integer(d.rof, 'rof', 1, 1000000),
    range: integer(d.range, 'range', 0, 256 * CELL),
    speed,
    radius,
    edgePercent: integer(d.edgePercent ?? 100, 'edgePercent', 0, 100),
    verses,
  }
}
function unit(d: Record<string, unknown>, weapons: Rules['weapons']): Unit {
  const ids = array(d.weapons ?? [], 'weapons').map((x) => identifier(x))
  for (const id of ids) check(weapons[id], 'UNKNOWN_WEAPON ' + id)
  const thresholds = array(d.thresholds ?? [], 'thresholds').map((x) =>
    integer(x, 'threshold', 1, 1000000),
  )
  check(
    (ids.length <= 1 && !thresholds.length) || (ids.length > 1 && thresholds.length === ids.length),
    'INVALID_STAGE_COUNT',
  )
  check(
    thresholds.every((v, i) => !i || v > thresholds[i - 1]!),
    'INVALID_THRESHOLD_ORDER',
  )
  let eliteThresholds: number[] | undefined
  if (d.eliteThresholds !== undefined && thresholds.length) {
    eliteThresholds = array(d.eliteThresholds, 'eliteThresholds').map((n) =>
      integer(n, 'eliteThreshold', 1, 1000000),
    )
    check(eliteThresholds.length === ids.length, 'INVALID_ELITE_STAGE_COUNT')
    check(
      eliteThresholds.every((v, i, a) => i === 0 || v > a[i - 1]!),
      'INVALID_ELITE_THRESHOLD_ORDER',
    )
  }
  return {
    hp: integer(d.hp, 'hp', 1, 10000000),
    armor: identifier(d.armor, 'armor'),
    sight: integer(d.sight, 'sight', 0, 256),
    movement: identifier(d.movement ?? 'ground'),
    cost: integer(d.cost ?? 0, 'cost', 0, 100000000),
    speed: integer(d.speed, 'speed', 0, CELL),
    immune: bool(d.immune),
    windup: integer(d.windup ?? 0, 'windup', 0, 10000),
    weapons: ids,
    thresholds,
    ...(eliteThresholds ? { eliteThresholds } : {}),
    rateUp: integer(d.rateUp ?? 1, 'rateUp', 1, 1000000),
    rateDown: integer(d.rateDown ?? 0, 'rateDown', 0, 1000000),
    tags: array(d.tags ?? [], 'tags').map((x) => identifier(x)),
  }
}

function player(raw: unknown, players: number[]) {
  const id = integer(raw, 'player', 1)
  check(players.includes(id), 'UNKNOWN_PLAYER ' + id)
  return id
}
function point(d: Record<string, unknown>, map: Board): Point {
  return { x: integer(d.x, 'x', 0, map.width - 1), y: integer(d.y, 'y', 0, map.height - 1) }
}
function board(
  id: string,
  d: Record<string, unknown>,
  units: Rules['units'],
  terrain: Rules['terrain'],
  registry: TriggerRegistry,
  strategy: Rules['strategy'],
): Board {
  const tiles = array(d.tiles, 'tiles').map((line) => {
    check(typeof line === 'string' && line.length > 0 && line.length <= 512, 'INVALID_ROW')
    for (const cell of line) check(Object.hasOwn(terrain, cell), 'UNKNOWN_TERRAIN ' + cell)
    return line
  })
  check(
    tiles.length > 0 && tiles.length <= 512 && tiles.every((t) => t.length === tiles[0]!.length),
    'INVALID_MAP_SIZE',
  )
  const players = array(d.players, 'players')
    .map((p) => integer(p, 'player', 1, 256))
    .sort((a, b) => a - b)
  check(players.length >= 1 && new Set(players).size === players.length, 'INVALID_PLAYERS')
  const map: Board = {
    id,
    tiles,
    width: tiles[0]!.length,
    height: tiles.length,
    players,
    spawns: [],
    zones: {},
    triggers: [],
    scoreLimit: integer(d.scoreLimit ?? 0, 'scoreLimit'),
    eliminate: bool(d.eliminate),
    diagonal: bool(d.diagonal, true),
  }
  const occupied = new Map<number, { owner: number; count: number; slots: number[] }>()
  for (const raw of array(d.spawns, 'spawns')) {
    const e = object(raw, 'spawn'),
      pos = point(e, map),
      type = identifier(e.type)
    const spec = units[type]
    check(spec, 'UNKNOWN_UNIT ' + type)
    const index = pos.y * map.width + pos.x
    const owner = d.match && e.owner === 0 ? 0 : player(e.owner, players)
    const foot = strategy?.products[type]?.group === 'infantry' && spec.movement !== 'air'
    const existing = occupied.get(index)
    check(!existing || (foot && existing.owner === owner && existing.count < 3), 'OCCUPIED ' + index)
    check(terrain[tiles[pos.y]![pos.x]!]![spec.movement], 'IMPASSABLE_SPAWN ' + type)
    const count = foot ? (existing?.count ?? 0) + 1 : 3
    const slots = existing?.slots ?? []
    const requested =
      foot && e.subcell !== undefined ? integer(e.subcell, 'spawn.subcell', 2, 4) : undefined
    const subcell =
      requested && !slots.includes(requested) ? requested : [2, 3, 4].find((v) => !slots.includes(v))!
    if (foot) slots.push(subcell)
    occupied.set(index, { owner, count, slots })
    map.spawns.push({
      ...(typeof e.neutral === 'string' && ['neutral', 'special', 'civilian'].includes(e.neutral)
        ? { neutral: e.neutral }
        : {}),
      ...pos,
      type,
      owner,
      ...(foot && (count > 1 || requested) ? { subcell } : {}),
      ...(e.health !== undefined ? { health: integer(e.health, 'spawn.health', 1, 256) } : {}),
      ...(e.mission === 'Guard' ||
      e.mission === 'Area Guard' ||
      e.mission === 'Move' ||
      e.mission === 'Sleep'
        ? { mission: e.mission }
        : {}),
      ...(e.veterancy !== undefined ? { veterancy: integer(e.veterancy, 'spawn.veterancy', 0) } : {}),
      ...(e.direction !== undefined
        ? { direction: integer(e.direction, 'spawn.direction', 0, 255) }
        : {}),
    })
  }
  map.zones = rows(d.zones ?? {}, 'zones', (row) => point(row, map))
  const triggers = rows<Trigger>(d.triggers ?? {}, 'triggers', (t, key) => {
    const ctx = { map, units }
    const on = registry.parse('events', t.on, ctx)
    const actions = array(t.actions, 'actions').map((raw) => registry.parse('actions', raw, ctx, on.type))
    check(actions.length > 0, 'MISSING_ACTIONS')
    const when = array(t.when ?? [], 'conditions').map((c) =>
      registry.parse('conditions', c, ctx, on.type),
    )
    return {
      id: key,
      on,
      actions,
      when,
      enabled: bool(t.enabled, true),
      delay: integer(t.delay ?? 1, 'delay', 1),
      once: bool(t.once),
      priority: integer(t.priority ?? 0, 'priority'),
    }
  })
  map.triggers = Object.values(triggers).sort((a, b) => a.priority - b.priority || compare(a.id, b.id))
  for (const t of map.triggers)
    for (const a of t.actions)
      if (a.type === 'toggle') check(triggers[String(a.args.rule)], 'UNKNOWN_TRIGGER ' + a.args.rule)
  return map
}

export function parseRules(tables: Fields, mapId: string, override?: TriggerRegistry): Rules {
  const weapons = rows(tables.weapons ?? {}, 'weapons', weapon)
  const units = rows(tables.units, 'units', (d) => unit(d, weapons))
  const terrain = rows(tables.terrain, 'terrain', (d, key) => {
    check(key.length === 1, 'TERRAIN_REQUIRES_SINGLE_LETTER')
    return Object.fromEntries(Object.entries(d).map(([m, v]) => [identifier(m), integer(v, m, 0, 100)]))
  })
  const settings = object(object(tables.settings ?? {}, 'settings').world ?? {}, 'settings/world')
  const overload = array(settings.overload ?? [], 'overload').map((v) => {
    const item = object(v, 'overload')
    return {
      count: integer(item.count, 'count', 1),
      damage: integer(item.damage, 'damage'),
      interval: integer(item.interval, 'interval', 1),
    }
  })
  check(
    overload.every((v, i) => i === 0 || v.count > overload[i - 1]!.count),
    'INVALID_OVERLOAD_ORDER',
  )
  const maps = object(tables.maps, 'maps')
  try {
    const data = object(maps[mapId], mapId)
    const strategy = data.match === undefined ? undefined : parseStrategy(tables, units, weapons)
    const usesSites =
      strategy &&
      record(data.triggers) &&
      Object.values(data.triggers).some(
        (t) =>
          record(t) &&
          ((record(t.on) && t.on.type === 'site:changed') ||
            (Array.isArray(t.actions) &&
              t.actions.some((a) => record(a) && a.type === 'field:transfer'))),
      )
    const registry = override ?? (usesSites ? siteTriggers : strategy ? battleTriggers : standardTriggers)
    const behaviors = rows(tables.behaviors ?? {}, 'behaviors', (d, key) => {
      check(units[key], 'UNKNOWN_BEHAVIOR_UNIT ' + key)
      const policy = (value: unknown) => {
        check(
          typeof value === 'string' &&
            ['passive', 'retaliate', 'sight', 'pursue', 'hunt', 'default'].includes(value),
          'INVALID_BEHAVIOR ' + key,
        )
        return value
      }
      return {
        ...(d.neutral !== undefined ? { neutral: policy(d.neutral) } : {}),
        ...(d.player !== undefined ? { player: policy(d.player) } : {}),
      }
    })
    const map = board(mapId, data, units, terrain, registry, strategy)
    if (strategy) parseMatch(map, data, strategy)
    return {
      ...(strategy ? { strategy } : {}),
      ...(Object.keys(behaviors).length ? { behaviors } : {}),
      triggerFingerprint: registry.fingerprint,
      map,
      units,
      weapons,
      terrain,
      overload,
      tickRate: integer(settings.tickRate ?? 15, 'tickRate', 1, 120),
    }
  } catch (e) {
    throw Error('maps/' + mapId + ' ' + String(e))
  }
}
