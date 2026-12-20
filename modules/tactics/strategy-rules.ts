import { bridgeSections } from './bridges.js'
import { check, compare, identifier, integer, record } from '../../packages/contracts/data.js'
import type { Fields } from '../../packages/contracts/data.js'
import { CELL, inside } from './model.js'
import type { Rules, Board } from './model.js'
import { lanes, specials, effects, landTargets, waterTargets } from './strategy.js'
import type { Group, Effect, Special, Strategy, Product, Lane } from './strategy.js'

function list(v: unknown) {
  if (v === undefined) return []
  check(Array.isArray(v), 'EXPECTED_ARRAY')
  return v as unknown[]
}
const ids = (v: unknown) => list(v).map((x) => identifier(x))
function obj(v: unknown, key: string) {
  check(record(v), 'EXPECTED_OBJECT ' + key)
  return v
}
function flag(v: unknown, fallback = false) {
  if (v === undefined) return fallback
  check(typeof v === 'boolean', 'EXPECTED_BOOLEAN')
  return v
}
export function parseStrategy(
  tables: Fields,
  units: Rules['units'],
  weapons: Rules['weapons'],
): Strategy {
  const defs = obj(tables.products, 'products')
  const options = obj(obj(tables.settings, 'settings').strategy, 'strategy')
  // Apply pace settings once to the composed roster, including mod units.
  const movement = integer(options.movementPercent ?? 100, 'movementPercent', 1, 1000)
  const production = integer(options.productionPercent ?? 100, 'productionPercent', 1, 1000)
  const harvest = integer(options.harvestPercent ?? 100, 'harvestPercent', 1, 1000)
  const duration = (ticks: number, percent: number) => Math.max(1, Math.round((ticks * 100) / percent))
  for (const u of Object.values(units))
    if (u.speed) u.speed = Math.min(CELL, Math.max(1, Math.round((u.speed * movement) / 100)))
  const sideTable = obj(tables.sides, 'sides')
  function unit(v: unknown) {
    const id = identifier(v)
    check(units[id], 'UNKNOWN_UNIT ' + id)
    return id
  }
  function weapon(v: unknown) {
    if (v === undefined || v === '') return ''
    const id = identifier(v)
    check(weapons[id], 'UNKNOWN_WEAPON ' + id)
    return id
  }
  const sides: Strategy['sides'] = {}
  for (const key of Object.keys(sideTable).sort(compare)) {
    const data = obj(sideTable[key], key)
    sides[identifier(key)] = {
      countries: ids(data.countries),
      mcv: unit(data.mcv),
      infantry: unit(data.infantry),
      ...(data.crew
        ? { crew: unit(data.crew), survivorDivisor: integer(data.survivorDivisor, 'survivor divisor', 1) }
        : {}),
      ...(data.engineer ? { engineer: unit(data.engineer) } : {}),
      ...(data.disguise ? { disguise: unit(data.disguise) } : {}),
      drop: unit(data.drop ?? data.infantry),
      dropCount: integer(data.dropCount ?? 6, 'drop count', 1, 32),
    }
  }
  const armaments: Strategy['weapons'] = {}
  for (const key of Object.keys(weapons)) {
    const value = obj(obj(tables.weapons, 'weapons')[key], key)
    const effect = (value.effect ?? 'damage') as Effect
    check(effects.includes(effect), 'UNKNOWN_WEAPON_EFFECT')
    armaments[key] = {
      effect,
      affectsAllies: flag(value.affectsAllies, true),
      ...(value.singleBlast ? { singleBlast: flag(value.singleBlast) } : {}),
      ...(value.dislodge ? { dislodge: flag(value.dislodge) } : {}),
      radiation: integer(value.radiation ?? 0, 'radiation', 0, 10000),
      breach: flag(value.breach),
      air: flag(value.air),
      ground: flag(value.ground, true),
      burst: integer(value.burst ?? 1, 'burst', 1, 30),
      delay: integer(value.delay ?? 3, 'burstDelay', 1, 600),
      homing: flag(value.homing),
      minimum: integer(value.minimum ?? 0, 'minRange'),
    }
    if (value.windup !== undefined)
      armaments[key]!.windup = integer(value.windup, 'weapon windup', 0, 9000)
    if (value.missile !== undefined) {
      const type = unit(value.missile)
      check(units[type]!.movement === 'air' && weapons[key]!.speed > 0, 'INVALID_MISSILE')
      armaments[key]!.missile = type
    }
    if (value.flight) {
      const flight = obj(value.flight, 'flight')
      check(weapons[key]!.speed > 0, 'INVALID_ROCKET_SPEED')
      armaments[key]!.flight = {
        acceleration: integer(flight.acceleration, 'acceleration', 1, 128 * CELL),
        altitude: integer(flight.altitude, 'altitude', 0, 64 * CELL),
      }
    }
    if (value.detonation) armaments[key]!.detonation = weapon(value.detonation)
    if (value.shrapnel) {
      const fragment = obj(value.shrapnel, 'shrapnel'),
        id = weapon(fragment.weapon)
      check(id, 'EMPTY_FRAGMENT')
      armaments[key]!.shrapnel = { weapon: id, count: integer(fragment.count, 'fragmentCount', 1, 32) }
    }
  }
  // Reject self-references and unbounded secondary explosions during MOD
  // compilation, before they can enter the queue of a deterministic tick.
  for (const arm of Object.values(armaments)) {
    let next = arm.shrapnel,
      multiplier = 1,
      children = 0
    while (next) {
      multiplier *= next.count
      children += multiplier
      check(children <= 128, 'EXCESSIVE_FRAGMENTS')
      next = armaments[next.weapon]!.shrapnel
    }
  }
  const products: Record<string, Product> = {}
  for (const id of Object.keys(defs).sort(compare)) {
    try {
      const u = units[unit(id)]!
      const d = obj(defs[id], id)
      const group = d.group as Group
      check(group === 'civilian' || lanes.includes(group), 'UNKNOWN_GROUP')
      const structure = ['structure', 'defense', 'civilian'].includes(group)
      const faction = d.faction ? identifier(d.faction) : ''
      check(!faction || sides[faction], 'UNKNOWN_SIDE ' + faction)
      const special = (d.special ?? '') as Special | ''
      check(!special || specials.includes(special), 'UNKNOWN_SPECIAL')
      const producers = ids(d.producers) as Lane[]
      check(
        producers.every((p) => lanes.includes(p)),
        'UNKNOWN_LANE',
      )
      const requires = list(d.requires).map((item) =>
        typeof item === 'string' ? [identifier(item)] : ids(item),
      )
      check(
        requires.every((items) => items.length),
        'EMPTY_PREREQUISITE',
      )
      const width = integer(d.width ?? 1, 'width', 1, 20),
        height = integer(d.height ?? 1, 'height', 1, 20)
      check(structure ? u.speed === 0 : width * height === 1, 'INVALID_FOOTPRINT')
      const landTarget = (d.landTarget ?? 'both') as Product['landTarget'],
        waterTarget = (d.waterTarget ?? 'surface') as Product['waterTarget']
      check(
        landTargets.includes(landTarget) && waterTargets.includes(waterTarget),
        'INVALID_WEAPON_DOMAIN',
      )
      let exit: Product['exit'] = null
      if (d.exit) {
        const door = obj(d.exit, 'factory exit')
        exit = {
          x: integer(door.x, 'exit.x', 0, width - 1),
          y: integer(door.y, 'exit.y', 0, height - 1),
          dx: integer(door.dx, 'exit.dx', -1, 1),
          dy: integer(door.dy, 'exit.dy', -1, 1),
        }
        check(structure && !!(exit.dx || exit.dy), 'INVALID_FACTORY_EXIT')
      }
      const unload = d.unload ? obj(d.unload, 'unload') : undefined
      const pads = list(d.pads ?? []).map((row) => {
        const cell = obj(row, 'airfield pad')
        return { x: integer(cell.x, 'pad.x', 0, width - 1), y: integer(cell.y, 'pad.y', 0, height - 1) }
      })
      if (pads.length)
        check(
          producers.includes('aircraft') &&
            pads.length === d.occupants &&
            new Set(pads.map((q) => q.y * width + q.x)).size === pads.length,
          'INVALID_AIRFIELD_PADS',
        )
      const wing = d.airWing ? obj(d.airWing, 'airWing') : undefined
      const turnRate = d.turnRate ?? (group === 'naval' ? options.navalTurnRate : undefined)
      const team = d.strikeTeam ? obj(d.strikeTeam, 'strikeTeam') : null
      const teamGun = team ? weapon(team.weapon) : ''
      if (team) check(armaments[teamGun]?.effect === 'damage', 'BAD_AIRSTRIKE_WEAPON')
      products[id] = {
        ...(unload
          ? {
              unload: {
                x: integer(unload.x, 'unload.x', 0, width - 1),
                y: integer(unload.y, 'unload.y', 0, height - 1),
              },
            }
          : {}),
        ...(pads.length ? { pads } : {}),
        ...(structure && flag(d.crewed) ? { crewed: true } : {}),
        ...(structure && d.gateTime ? { gateTime: integer(d.gateTime, 'gateTime', 1, 900) } : {}),
        ...(d.camouflageDelay
          ? { camouflageDelay: integer(d.camouflageDelay, 'camouflageDelay', 1, 9000) }
          : {}),
        ...(structure && d.buildup ? { buildup: integer(d.buildup, 'buildup', 1, 9000) } : {}),
        ...(!structure && turnRate ? { turnRate: integer(turnRate, 'turnRate', 1, 128) } : {}),
        ...(wing
          ? {
              airWing: {
                type: unit(wing.type),
                ...(wing.weapon ? { weapon: weapon(wing.weapon) } : {}),
                size: integer(wing.size, 'airWing.size', 1, 12),
                rebuild: integer(wing.rebuild, 'airWing.rebuild', 1, 36000),
              },
            }
          : {}),
        ...(team
          ? {
              strikeTeam: {
                ...(team.aircraft ? { aircraft: unit(team.aircraft) } : {}),
                weapon: teamGun,
                planes: integer(team.planes, 'planes', 1, 8),
                elitePlanes: integer(team.elitePlanes ?? team.planes, 'elitePlanes', 1, 8),
                recharge: integer(team.recharge, 'recharge', 1),
                eliteRecharge: integer(team.eliteRecharge ?? team.recharge, 'eliteRecharge', 1),
                arrival: integer(team.arrival ?? 42, 'arrival', 1, 150),
                spacing: integer(team.spacing ?? 3, 'spacing', 1, 20),
              },
            }
          : {}),
        landTarget,
        waterTarget,
        sensors: integer(d.sensors ?? 0, 'sensors', 0, 64),
        group,
        width,
        height,
        solidRows: integer(d.solidRows ?? width, 'solidRows', 1, width),
        exit,
        faction,
        countries: ids(d.countries),
        excluded: ids(d.excluded),
        producers,
        requires,
        bypass: ids(d.bypass),
        provides: ids(d.provides),
        tech: integer(d.tech ?? (group === 'civilian' ? -1 : 1), 'tech', -1, 100),
        limit: integer(d.limit ?? 0, 'limit'),
        time: duration(
          integer(d.time ?? Math.max(15, Math.floor((u.cost * 63) / 100)), 'time', 1, 1000000),
          production,
        ),
        power: integer(d.power ?? 0, 'power', -100000, 100000),
        powered: flag(d.powered),
        gapRadius: integer(d.gapRadius ?? 0, 'gapRadius', 0, 50),
        anchor: flag(d.anchor, group === 'structure'),
        wallRange: integer(d.wallRange ?? 0, 'wallRange', 0, 32),
        adjacent: integer(d.adjacent ?? 2, 'adjacent', 0, 32),
        marine: flag(d.marine),
        capturable: flag(d.capturable, structure),
        repairable: flag(d.repairable, structure),
        sellable: flag(d.sellable, structure && group !== 'civilian'),
        deploy: d.deploy ? unit(d.deploy) : '',
        bonus: d.bonus ? unit(d.bonus) : '',
        ...(d.recycleValue !== undefined
          ? { recycleValue: integer(d.recycleValue, 'recycleValue') }
          : {}),
        income: integer(d.income ?? 0, 'income'),
        initial: integer(d.initial ?? 0, 'initial'),
        incomeDelay: integer(d.incomeDelay ?? 100, 'incomeDelay', 1),
        worker: d.worker ? unit(d.worker) : '',
        workers: integer(d.workers ?? 0, 'workers', 0, 20),
        ...(d.harvestRate
          ? { harvestRate: duration(integer(d.harvestRate, 'harvestRate', 1), harvest) }
          : {}),
        regen: integer(d.regen ?? 500, 'regen', 1),
        storage: integer(d.storage ?? 0, 'storage', 0, 5000),
        size: integer(d.size ?? 1, 'size', 1, 1000),
        loadLimit: integer(d.loadLimit ?? 1, 'limit', 1, 1000),
        passengerMode: integer(d.passengerMode ?? 0, 'passengerMode', 0, 63),
        passengerWeapons: list(d.passengerWeapons).map(weapon),
        demolition: weapon(d.demolition),
        extraPower: integer(d.extraPower ?? 100, 'extraPower', -100000, 100000),
        occupants: integer(d.occupants ?? 0, 'occupants', 0, 100),
        deathWeapon: weapon(d.deathWeapon),
        deathPercent: integer(d.deathPercent ?? 100, 'death damage', 0, 10000),
        dropCount: integer(d.dropCount ?? 0, 'drop count', 0, 32),
        special,
        payload: weapon(d.payload),
        charge: integer(d.charge ?? 900, 'charge', 1, 90000),
        range: integer(d.range ?? 3, 'radius', 1, 32),
        secondary: weapon(d.secondary),
        antiAir: ids(d.antiAir).map(weapon),
        occupy: weapon(d.occupy),
        alternate: weapon(d.alternate),
        trainable: flag(d.trainable, true),
        veteranAbilities: ids(d.veteranAbilities ?? ['faster', 'stronger', 'firepower', 'rof']),
        eliteAbilities: ids(d.eliteAbilities ?? ['faster', 'stronger', 'firepower', 'rof', 'self_heal']),
        elite: weapon(d.elite),
        eliteSecondary: weapon(d.eliteSecondary),
        eliteOccupy: weapon(d.eliteOccupy),
        eliteStages: list(d.eliteStages).map(weapon),
        eliteAntiAir: list(d.eliteAntiAir).map(weapon),
        elitePassengerWeapons: list(d.elitePassengerWeapons).map(weapon),
        ammo: integer(d.ammo ?? 0, 'ammo', 0, 500),
        ...(d.deployFireDelay !== undefined
          ? { deployFireDelay: integer(d.deployFireDelay, 'deployFireDelay', 0, 900) }
          : {}),
        ...(d.fireRatePercent !== undefined
          ? { fireRatePercent: integer(d.fireRatePercent, 'fireRatePercent', 1, 1000) }
          : {}),
        ...(d.flightLevel !== undefined
          ? { flightLevel: integer(d.flightLevel, 'flightLevel', 1, 4096) }
          : {}),
        reload: integer(d.reload ?? 30, 'reload', 1),
        grants: ids(d.grants),
      }
    } catch (error) {
      throw Error('products/' + id + ' ' + String(error))
    }
  }
  for (const id of Object.keys(units)) check(products[id], 'MISSING_PRODUCT ' + id)
  const known = new Set([
    ...Object.keys(sides).map((id) => 'stolen-' + id),
    ...Object.keys(products),
    ...Object.values(products).flatMap((p) => [...p.provides, ...p.grants]),
  ])
  for (const [id, p] of Object.entries(products)) {
    for (const req of [...p.requires.flat(), ...p.bypass])
      check(known.has(req), 'UNKNOWN_PREREQUISITE ' + id + '/' + req)
  }
  for (const d of Object.values(products)) {
    const team = d.strikeTeam
    if (team?.aircraft) {
      const def = units[team.aircraft]!
      check(
        def.movement === 'air' &&
          def.speed &&
          def.weapons[0] === team.weapon &&
          products[team.aircraft]?.ammo === armaments[team.weapon]!.burst,
        'INVALID_STRIKE_AIRCRAFT',
      )
    }
    const wing = d.airWing
    if (wing)
      check(
        units[wing.type]!.movement === 'air' &&
          products[wing.type]?.ammo &&
          !products[wing.type]!.airWing,
        'INVALID_CARRIER_WING',
      )
  }
  const config = (key: string, fallback: number, min = 1, max = 1000000) =>
    integer(options[key] ?? fallback, key, min, max)
  const result: Strategy = {
    products,
    weapons: armaments,
    sides,
    crateDelay: config('crateDelay', 2700),
    crateMoney: config('crateMoney', 2000, 0),
    crateWeights: list(options.crateWeights ?? [10, 10, 10, 20, 10, 10, 20, 20]).map((v) =>
      integer(v, 'crate weight', 0, 10000),
    ),
    bridgeStrength: config('bridgeStrength', 1500, 0),
    crashPercent: config('crashPercent', 50, 0, 1000),
    chronoTrigger: flag(options.chronoTrigger, true),
    ...(options.chronoDelayPercent === undefined
      ? {}
      : { chronoDelayPercent: config('chronoDelayPercent', 100) }),
    chronoDistance: config('chronoDistance', 48),
    chronoThreshold: config('chronoThreshold', 0, 0),
    chronoMinimum: config('chronoMinimum', 16, 0),
    stormDelay: config('stormDelay', 45, 0),
    stormDuration: config('stormDuration', 180, 1, 1800),
    stormHit: config('stormHit', 10),
    stormScatter: config('stormScatter', 5),
    stormRadius: config('stormRadius', 5, 0, 32),
    stormSeparation: config('stormSeparation', 3, 0, 32),
    stormWindup: config('stormWindup', 72, 1, 300),
    radiationDelay: config('radiationDelay', 16, 1, 900),
    radiationStep: config('radiationStep', 90, 1, 900),
    radiationScale: config('radiationScale', 1, 1, 100),
    radiationLimit: config('radiationLimit', 500, 1, 10000),
    radiationDamage: config('radiationDamage', 20, 0, 1000),
    radiationVerses: Object.fromEntries(
      Object.entries(obj(options.radiationVerses ?? {}, 'radiationVerses')).map(([id, value]) => [
        identifier(id),
        integer(value, 'radiation armor', 0, 10000),
      ]),
    ),
    shieldDuration: config('shieldDuration', 750),
    spyBlackout: config('spyBlackout', 1000),
    ...(flag(options.multiEngineer) ? { multiEngineer: true } : {}),
    spySteal: config('spySteal', 50, 0, 100),
    forceDuration: config('forceDuration', 500),
    forceBlackout: config('forceBlackout', 1000, 0),
    ...(options.depositUnitsPerLoad === undefined
      ? {}
      : { depositUnitsPerLoad: config('depositUnitsPerLoad', 1, 1, 100) }),
    ...(options.airdropSpeedPercent === undefined
      ? {}
      : { airdropSpeedPercent: config('airdropSpeedPercent', 100, 1, 1000) }),
    oreValue: config('oreValue', 25),
    gemValue: config('gemValue', 50),
    capacity: config('capacity', 12),
    growth: config('growth', 450, 0),
    spread: config('spread', 900, 0),
    neutralPolicies: neutralPolicies(options),
    playersAttackNeutral: flag(options.playersAttackNeutral),
    nukeDelay: config('nukeDelay', 60),
    mineDelay: config('mineDelay', 180, 0),
    loadDelay: duration(config('loadDelay', 8), harvest),
    unloadDelay: duration(config('unloadDelay', 20), harvest),
    refund: config('refund', 50, 0, 100),
    repairStep: config('repairStep', 8),
    repairDelay: config('repairDelay', 14),
    repairRate: config('repairRate', 15, 0, 100),
    unitRepairStep: config('unitRepairStep', 10),
    unitRepairDelay: config('unitRepairDelay', 8),
    unitRepairCost: config('unitRepairCost', 20, 0, 100),
    hospitalDelay: config('hospitalDelay', 15),
    hospitalHeal: config('hospitalHeal', 1),
    workshopDelay: config('workshopDelay', 15),
    workshopHeal: config('workshopHeal', 5),
    selfHealDelay: config('selfHealDelay', 30),
    selfHealAmount: config('selfHealAmount', 0, 0),
    occupyDamage: config('occupyDamage', 100, 0, 1000),
    occupyRof: config('occupyRof', 100, 1, 1000),
    occupyRange: config('occupyRange', 0, 0, 64),
    bunkerDamage: config('bunkerDamage', 100, 0, 1000),
    bunkerRof: config('bunkerRof', 100, 1, 1000),
    bunkerRange: config('bunkerRange', 2, 0, 64),
    openDamage: config('openDamage', 100, 0, 1000),
    openRange: config('openRange', 0, 0, 64),
    prismSupport: config('prismSupport', 150, 0, 2000),
    prismDelay: config('prismDelay', 45),
    prismMax: config('prismMax', 8, 0, 50),
    multipleFactory: config('multipleFactory', 80, 1, 100),
    lowPowerMin: config('lowPowerMin', 50, 1, 100),
    lowPowerMax: config('lowPowerMax', 80, 1, 100),
    veteranRatio: config('veteranRatio', 3),
    veteranSpeed: config('veteranSpeed', 115),
    veteranDamage: config('veteranDamage', 125),
    veteranArmor: config('veteranArmor', 125),
    veteranRof: config('veteranRof', 80),
    purifierBonus: config('purifierBonus', 25, 0, 500),
    industrialCost: config('industrialCost', 75, 1, 100),
    drainDelay: config('drainDelay', 30),
    drainAmount: config('drainAmount', 30, 0),
    bombDelay: config('bombDelay', 450),
    bombDamage: config('bombDamage', 450),
    sellSurvivor: flag(options.sellSurvivor),
  }
  check(result.crateWeights.length <= 19, 'TOO_MANY_REWARDS')
  check(result.lowPowerMin <= result.lowPowerMax, 'BAD_POWER_RANGE')
  return result
}

export function parseMatch(map: Board, d: Record<string, unknown>, rules: Strategy) {
  check(map.players.length <= 16, 'INVALID_PLAYERS')
  const options = obj(d.match, 'map.match'),
    sides = obj(options.factions, 'factions')
  function point(raw: unknown) {
    const row = obj(raw, 'point')
    const p = { x: integer(row.x, 'x'), y: integer(row.y, 'y') }
    check(inside(map, p), 'OUT_OF_BOUNDS')
    return p
  }
  if (options.levels !== undefined) {
    map.levels = list(options.levels).map((row) => {
      check(
        typeof row === 'string' && row.length === map.width && /^[0-9a-v]+$/.test(row),
        'BAD_ELEVATION',
      )
      return row
    })
    check(map.levels.length === map.height, 'BAD_ELEVATION')
  }
  const factions: Record<number, string> = {},
    teams: Record<number, number> = {},
    assignments = obj(options.teams ?? {}, 'teams')
  const countries: Record<number, string> = {},
    selected = obj(options.countries ?? {}, 'countries')
  for (const id of map.players) {
    const side = identifier(sides[id], 'side')
    check(rules.sides[side], 'UNKNOWN_FACTION ' + side)
    const choices = rules.sides[side]!.countries
    const country = identifier(selected[id] ?? choices[0] ?? side)
    check(!choices.length || choices.includes(country), 'INVALID_COUNTRY ' + country)
    countries[id] = country
    factions[id] = side
    teams[id] = integer(assignments[id] ?? 0, 'team', 0, 16)
  }
  const seen = new Set<number>()
  const fields = list(options.fields).map((raw) => {
    const row = obj(raw, 'field'),
      p = point(row)
    const index = p.y * map.width + p.x
    check(!seen.has(index), 'DUPLICATE_DEPOSIT')
    seen.add(index)
    check(row.kind === 'ore' || row.kind === 'gem', 'INVALID_RESOURCE')
    return {
      ...p,
      kind: row.kind as 'ore' | 'gem',
      amount: integer(row.amount, 'resource amount', 1, rules.capacity),
    }
  })
  // Derive this once from the opening seats. Losing an opponent during
  // an ordinary battle must still end that match.
  const practice =
    map.players.length === 1 || (!!teams[map.players[0]!] && new Set(Object.values(teams)).size === 1)
  const obstacles: Record<number, string> = {}
  for (const [key, value] of Object.entries(obj(options.obstacles ?? {}, 'wall overlays'))) {
    const index = integer(Number(key), 'wall cell', 0, map.height * map.width - 1),
      id = identifier(value)
    check(
      key === String(index) &&
        rules.products[id] &&
        rules.products[id]!.width === 1 &&
        rules.products[id]!.height === 1,
      'INVALID_OBSTACLE',
    )
    obstacles[index] = id
  }
  map.match = {
    ...(practice ? { practice: true } : {}),
    teams,
    obstacles,
    crates: flag(options.crates),
    ...(options.underDeck
      ? {
          underDeck: Object.fromEntries(
            Object.entries(obj(options.underDeck, 'bridge base')).map(([key, v]) => {
              integer(Number(key), 'bridge cell', 0, map.width * map.height - 1)
              check(typeof v === 'string' && /^[gsrawbf][0-9a-v]$/.test(v), 'BAD_BRIDGE_BASE')
              return [key, v]
            }),
          ),
        }
      : {}),
    ...(record(options.bridgeScale)
      ? {
          bridgeScale: {
            x: integer(options.bridgeScale.x, 'bridge width factor', 1, 400),
            y: integer(options.bridgeScale.y, 'bridge height factor', 1, 400),
          },
        }
      : {}),
    bridges: bridgeSections(map.width, map.height, list(options.bridges)),
    factions,
    countries,
    starts: list(options.starts).map(point),
    fields,
    mines: list(options.mines).map(point),
    credits: integer(options.credits ?? 10000, 'credits', 0, 100000000),
    tech: integer(options.tech ?? 10, 'tech', 0, 100),
    ...(flag(options.fogOfWar, true) ? {} : { fogOfWar: false }),
    ...(flag(options.explored) ? { explored: true } : {}),
    neutralPolicies: neutralPolicies(options, rules.neutralPolicies),
    playersAttackNeutral: flag(options.playersAttackNeutral, rules.playersAttackNeutral),
    ...(options.allyBase === false ? { allyBase: false } : {}),
    ...(flag(options.multiEngineer) || rules.multiEngineer ? { multiEngineer: true } : {}),
    ...(flag(options.solidBridges) ? { solidBridges: true } : {}),
    ...(options.crateRate ? { crateRate: integer(options.crateRate, 'crate rate', 1, 100) } : {}),
    ...(flag(options.invincibleTech) ? { invincibleTech: true } : {}),
    ...(flag(options.alwaysRadar) ? { alwaysRadar: true } : {}),
    ...(flag(options.autoRepair) ? { autoRepair: true } : {}),
    redeploy: flag(options.redeploy, true),
    shortGame: flag(options.shortGame, true),
    grow: flag(options.grow, true),
    superweapons: flag(options.superweapons, true),
  }
}
function neutralPolicies(
  raw: Record<string, unknown>,
  defaults: Record<string, string> = { neutral: 'pursue', special: 'hunt', civilian: 'passive' },
) {
  const result = { ...defaults }
  for (const name of ['neutral', 'special', 'civilian']) {
    const value = raw[name + 'Behavior']
    if (value === undefined) continue
    check(
      typeof value === 'string' && ['passive', 'retaliate', 'sight', 'pursue', 'hunt'].includes(value),
      'INVALID_NEUTRAL_BEHAVIOR',
    )
    result[name] = value
  }
  return result
}
