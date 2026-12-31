import { factoryTiming, stageDelay, saleDelay, constructionDelay } from './timing.js'
import { bridgeSections } from './bridges.js'
import { frontRules } from './front-rules.js'
import { check, compare, identifier, integer, record } from '../../packages/contracts/data.js'
import type { Fields } from '../../packages/contracts/data.js'
import { CELL, inside } from './model.js'
import type { Rules, Board } from './model.js'
import {
  defaultBurstDelay,
  lanes,
  priceGroups,
  specials,
  effects,
  landTargets,
  waterTargets,
} from './strategy.js'
import type { Group, Effect, Special, Strategy, Product, Lane, PriceGroups } from './strategy.js'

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
function missionTiming(data: Record<string, unknown>, harvest: number): NonNullable<Strategy['timing']> {
  const delay = (key: string) => {
    const base = integer(data[key] ?? 0, key, 0, 36000)
    return base && Math.max(1, Math.round((base * 100) / harvest))
  }
  const miner = data.slaveMiner === undefined ? undefined : obj(data.slaveMiner, 'slaveMiner')
  const magnetic = data.magnetic === undefined ? undefined : obj(data.magnetic, 'magnetic')
  const hover = data.hover === undefined ? undefined : obj(data.hover, 'hover')
  return {
    ...(miner
      ? {
          slaveMiner: {
            shortScan: integer(miner.shortScan, 'slaveMiner.shortScan', 1, 1024),
            longScan: integer(miner.longScan, 'slaveMiner.longScan', 1, 1024),
            slaveScan: integer(miner.slaveScan, 'slaveMiner.slaveScan', 1, 1024),
            scanCorrection: integer(miner.scanCorrection, 'slaveMiner.scanCorrection', 0, 1024),
            kickFrameDelay: integer(miner.kickFrameDelay, 'slaveMiner.kickFrameDelay', 0, 36000),
            managerRate: integer(miner.managerRate, 'slaveMiner.managerRate', 1, 3600),
            transformDelay: integer(miner.transformDelay, 'slaveMiner.transformDelay', 1, 3600),
          },
        }
      : {}),
    ...(data.tiberiumShortScan !== undefined
      ? { tiberiumShortScan: integer(data.tiberiumShortScan, 'tiberiumShortScan', 1, 1024) }
      : {}),
    ...(data.tiberiumLongScan !== undefined
      ? { tiberiumLongScan: integer(data.tiberiumLongScan, 'tiberiumLongScan', 1, 1024) }
      : {}),
    ...(hover
      ? {
          hover: {
            height: integer(hover.height, 'hoverHeight', 1, 4096),
            bob: integer(hover.bob, 'hoverBob', 2, 1000),
            damping: integer(hover.damping, 'hoverDampen', 0, 99),
            acceleration: integer(hover.acceleration ?? 1, 'hoverAcceleration', 1, 9000),
            brake: integer(hover.brake ?? 1, 'hoverBrake', 1, 9000),
          },
        }
      : {}),
    ...(data.paradropRadius !== undefined
      ? { paradropRadius: integer(data.paradropRadius, 'paradropRadius', 1, 65536) }
      : {}),
    ...(data.parachuteMaxFallRate !== undefined
      ? { parachuteMaxFallRate: integer(data.parachuteMaxFallRate, 'parachuteMaxFallRate', -4096, -1) }
      : {}),
    ...(magnetic
      ? {
          magnetic: {
            speed: integer(magnetic.speed, 'magnetic.speed', 1, 256),
            turnRate: integer(magnetic.turnRate, 'magnetic.turnRate', 1, 128),
            climb: integer(magnetic.climb, 'magnetic.climb', 1, 4096),
            height: integer(magnetic.height, 'magnetic.height', 1, 65536),
            acceleration: integer(magnetic.acceleration, 'magnetic.acceleration', 1, 256),
            wobbles: integer(magnetic.wobbles, 'magnetic.wobbles', 0, 15000),
            deviation: integer(magnetic.deviation, 'magnetic.deviation', 0, 4096),
          },
        }
      : {}),
    ...(data.flightLevel !== undefined
      ? { flightLevel: integer(data.flightLevel, 'flightLevel', 1, 65536) }
      : {}),
    ...(data.guardRate !== undefined ? { guardRate: integer(data.guardRate, 'guardRate', 1, 3600) } : {}),
    ...(data.areaGuardRate !== undefined
      ? { areaGuardRate: integer(data.areaGuardRate, 'areaGuardRate', 1, 3600) }
      : {}),
    ...(data.moveMissionRate !== undefined
      ? { moveMissionRate: integer(data.moveMissionRate, 'moveMissionRate', 1, 3600) }
      : {}),
    ...(data.unloadMissionRate !== undefined
      ? { unloadMissionRate: integer(data.unloadMissionRate, 'unloadMissionRate', 1, 3600) }
      : {}),
    ...(data.attackMissionRate !== undefined
      ? { attackMissionRate: integer(data.attackMissionRate, 'attackMissionRate', 1, 3600) }
      : {}),
    ...(data.guardMissionRate !== undefined
      ? { guardMissionRate: integer(data.guardMissionRate, 'guardMissionRate', 1, 3600) }
      : {}),
    ...(data.guardAARate !== undefined
      ? { guardAARate: integer(data.guardAARate, 'guardAARate', 1, 3600) }
      : {}),
    ...(data.ballisticScatter !== undefined
      ? { ballisticScatter: integer(data.ballisticScatter, 'ballisticScatter', 0, 4096) }
      : {}),
    gravity: integer(data.gravity ?? hover?.gravity ?? 6, 'gravity', 1, 100),
    mineChance: integer(data.mineChance ?? 0, 'mineChance', 0, 1000000),
    mineYield: integer(data.mineYield ?? 1, 'mineYield', 1, 1000),
    dockRequestDelay: delay('dockRequestDelay'),
    dockDelay: delay('dockDelay'),
    chronoDockDelay: delay('chronoDockDelay'),
    departureDelay: delay('departureDelay'),
    driveThreshold: integer(data.driveThreshold ?? 0, 'driveThreshold', 0, 64),
    ...(data.diagonalSteps
      ? { diagonalSteps: integer(data.diagonalSteps, 'diagonalSteps', 1, 2048) }
      : {}),
    diagonalThreshold: integer(data.diagonalThreshold ?? 0, 'diagonalThreshold', -64, 64),
    brakingDistance: integer(data.brakingDistance ?? 500, 'brakingDistance', 0, 65536),
    deceleration: integer(data.deceleration ?? 2, 'deceleration', 0, 1000),
    minimumThrottle: integer(data.minimumThrottle ?? 300, 'minimumThrottle', 1, 1000),
    oreSpeed: Object.fromEntries(
      Object.entries(obj(data.oreSpeed ?? {}, 'oreSpeed')).map(([key, v]) => [
        identifier(key),
        integer(v, 'oreSpeed', 1, 1000),
      ]),
    ),
  }
}

export function parseStrategy(
  tables: Fields,
  units: Rules['units'],
  weapons: Rules['weapons'],
): Strategy {
  const defs = obj(tables.products, 'products')
  const options = obj(obj(tables.settings, 'settings').strategy, 'strategy')
  const config = (key: string, fallback: number, min = 1, max = 1000000) =>
    integer(options[key] ?? fallback, key, min, max)
  const stages = config('factoryStages', 0, 0, 255)
  const buildSpeed = config('buildSpeed', 70, 1, 1000)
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
      ...(data.technician ? { technician: unit(data.technician) } : {}),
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
    const burst = integer(value.burst ?? 1, 'burst', 1, 30)
    const guidance = value.guidance ? obj(value.guidance, 'guidance') : undefined
    armaments[key] = {
      effect,
      ...(flag(value.culling) ? { culling: true } : {}),
      ...(flag(value.suicide) ? { suicide: true } : {}),
      ...(flag(value.electricAssault) ? { electricAssault: true as const } : {}),
      ...(value.fireInTransport === false ? { fireInTransport: false as const } : {}),
      ...(flag(value.centered) ? { centered: true } : {}),
      ...(value.decloakToFire === false ? { decloakToFire: false } : {}),
      ...(value.proneDamage !== undefined
        ? { proneDamage: integer(value.proneDamage, 'prone damage', 0, 10000) }
        : {}),
      ...(flag(value.cellRangefinding) ? { cellRangefinding: true } : {}),
      ...(flag(value.omniFire) ? { omniFire: true } : {}),
      ...(value.diskCharge !== undefined
        ? { diskCharge: integer(value.diskCharge, 'diskCharge', 1, 600) }
        : {}),
      ...(flag(value.inaccurate) ? { inaccurate: true } : {}),
      ...(flag(value.flakScatter) ? { flakScatter: true } : {}),
      ...(guidance
        ? {
            guidance: {
              acceleration: integer(guidance.acceleration, 'guidance.acceleration', 1, 256),
              turnRate: integer(guidance.turnRate, 'guidance.turnRate', 1, 256),
              arm: integer(guidance.arm, 'guidance.arm', 0, 900),
              level: flag(guidance.level),
              ...(guidance.trailerFrames !== undefined
                ? {
                    trailerFrames: integer(guidance.trailerFrames, 'trailer duration', 1, 4096),
                    trailerInterval: integer(guidance.trailerInterval, 'trailer interval', 1, 4096),
                  }
                : {}),
              ...(guidance.courseLock !== undefined
                ? { courseLock: integer(guidance.courseLock, 'courseLock', 0, 600) }
                : {}),
            },
          }
        : {}),
      ...(value.vertical !== undefined ? { vertical: integer(value.vertical, 'vertical', 1, 256) } : {}),
      ...(flag(value.subjectToCliffs) ? { subjectToCliffs: true } : {}),
      ...(flag(value.subjectToElevation) ? { subjectToElevation: true } : {}),
      ...(flag(value.subjectToWalls) ? { subjectToWalls: true } : {}),
      ...(flag(value.arcing)
        ? {
            arcing: true,
            ...(value.muzzleFrames !== undefined
              ? { muzzleFrames: integer(value.muzzleFrames, 'muzzleFrames', 0, 4096) }
              : {}),
          }
        : {}),
      ...(value.impactFrames !== undefined
        ? { impactFrames: integer(value.impactFrames, 'impactFrames', 0, 4096) }
        : {}),
      affectsAllies: flag(value.affectsAllies, true),
      ...(value.singleBlast ? { singleBlast: flag(value.singleBlast) } : {}),
      ...(value.ambient !== undefined ? { ambient: integer(value.ambient, 'ambient', 1, 1000000) } : {}),
      ...(value.dislodge ? { dislodge: flag(value.dislodge) } : {}),
      ...(flag(value.radiationWarhead) ? { radiationWarhead: true as const } : {}),
      ...(value.deployFrames !== undefined
        ? { deployFrames: integer(value.deployFrames, 'deployFrames', 1, 4096) }
        : {}),
      radiation: integer(value.radiation ?? 0, 'radiation', 0, 10000),
      breach: flag(value.breach),
      air: flag(value.air),
      ground: flag(value.ground, true),
      // A sonic shot creates one wave and immediately enters its full
      // reload, even on SonicZapE which declares Burst=2 in rulesmd.ini.
      burst: value.ambient !== undefined ? 1 : burst,
      ...(value.strafeSalvos !== undefined
        ? { strafeSalvos: integer(value.strafeSalvos, 'strafeSalvos', 1, 30) }
        : {}),
      delay: integer(value.delay ?? defaultBurstDelay, 'burstDelay', 1, 600),
      homing: flag(value.homing),
      minimum: integer(value.minimum ?? 0, 'minRange'),
    }
    if (value.spawnRecovery !== undefined)
      armaments[key]!.spawnRecovery = integer(value.spawnRecovery, 'spawnRecovery', 1, 36000)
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
      const course = flight.course === undefined ? undefined : obj(flight.course, 'rocket course')
      armaments[key]!.flight = {
        acceleration: integer(flight.acceleration, 'acceleration', 1, 128 * CELL),
        altitude: integer(flight.altitude, 'altitude', 0, 64 * CELL),
        ...(course
          ? {
              course: {
                pitch: integer(course.pitch, 'pitch', 0, 100),
                ...(course.initialPitch !== undefined
                  ? {
                      initialPitch: integer(course.initialPitch, 'initialPitch', 0, 100),
                      pause: integer(
                        course.pause,
                        'pause',
                        0,
                        value.windup === undefined ? 36000 : Number(value.windup),
                      ),
                    }
                  : {}),
                turn: integer(course.turn, 'turn', 1, 1571),
                rotation: integer(course.rotation, 'rotation', 1, 128),
                body: integer(course.body, 'body', 0, 4096),
                lazy: flag(course.lazy),
                forward: integer(course.forward, 'forward', -4096, 4096),
                secondForward: integer(course.secondForward ?? 0, 'secondForward', -4096, 4096),
                lateral: integer(course.lateral, 'lateral', -4096, 4096),
                height: integer(course.height, 'height', -4096, 4096),
                raise: integer(course.raise, 'raise', 0, 4096),
              },
            }
          : {}),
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
  const animationList = (v: unknown) => {
    const entries = ids(v)
    check(entries.length <= 128, 'EXCESSIVE_ANIMATIONS')
    return entries
  }
  let debris: Strategy['debris']
  if (options.debris !== undefined) {
    const cfg = obj(options.debris, 'debris')
    const pieces = obj(cfg.pieces, 'debris.pieces')
    debris = { metallic: animationList(cfg.metallic), pieces: {} }
    for (const [name, entry] of Object.entries(pieces)) {
      const piece = obj(entry, 'debris.piece')
      debris.pieces[identifier(name)] = {
        speed: integer(piece.speed, 'debris.speed', 1, 64),
        lift: integer(piece.lift, 'debris.lift', 1, 64),
        maxLift: integer(piece.maxLift ?? piece.lift, 'debris.maxLift', Number(piece.lift), 128),
        ...(piece.weapon ? { weapon: weapon(piece.weapon) } : {}),
        ...(piece.trail
          ? { trail: identifier(piece.trail), spacing: integer(piece.spacing, 'debris.spacing', 1, 60) }
          : {}),
      }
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
      const vhpScan = d.vhpScan
      check(
        vhpScan === undefined || vhpScan === 'none' || vhpScan === 'normal' || vhpScan === 'strong',
        'INVALID_VHP_SCAN',
      )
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
        const offset = door.offset ? obj(door.offset, 'exit offset') : null
        exit = {
          x: integer(door.x, 'exit.x', 0, width - 1),
          y: integer(door.y, 'exit.y', 0, height - 1),
          dx: integer(door.dx, 'exit.dx', -1, 1),
          dy: integer(door.dy, 'exit.dy', -1, 1),
          ...(offset
            ? {
                offset: {
                  x: integer(offset.x, 'exit offset.x', -128, 127),
                  y: integer(offset.y, 'exit offset.y', -128, 127),
                },
              }
            : {}),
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
      const provides = ids(d.provides)
      // Store fixed point in compiled rules. House totals below are transient.
      const costBonus =
        options.timing && provides.includes('discount')
          ? (Object.fromEntries(
              priceGroups.map((key) => {
                const name = key + 'CostBonus'
                return [key, integer(d[name] ?? 1000000, name, 0, 100000000)]
              }),
            ) as PriceGroups)
          : undefined
      const wing = d.airWing ? obj(d.airWing, 'airWing') : undefined
      const jet = d.jumpjet ? obj(d.jumpjet, 'jumpjet') : undefined
      const deployment = d.deployment ? obj(d.deployment, 'deployment') : undefined
      const muzzle = d.muzzle ? obj(d.muzzle, 'muzzle') : undefined
      const turnRate = d.turnRate ?? (group === 'naval' ? options.navalTurnRate : undefined)
      const team = d.strikeTeam ? obj(d.strikeTeam, 'strikeTeam') : null
      const kit = d.kit ? weapon(d.kit) : ''
      if (kit) {
        const action = armaments[kit]!.effect
        check(
          group === 'infantry' &&
            ((action === 'disarm' && u.tags.includes('engineer')) ||
              (action === 'disguise' && u.tags.includes('disguise'))),
          'BAD_KIT',
        )
      }
      const teamGun = team ? weapon(team.weapon) : ''
      if (team) check(armaments[teamGun]?.effect === 'damage', 'BAD_AIRSTRIKE_WEAPON')
      const timing =
        stages && d.time === undefined
          ? factoryTiming(
              u.cost,
              buildSpeed,
              integer(d.buildTimePercent ?? 100, 'buildTimePercent', 0, 10000),
              integer(d.buildCoefficient ?? 1, 'buildCoefficient', 1, 100),
              stages,
            )
          : undefined
      const ticks = timing
        ? timing.stages * stageDelay(timing)
        : integer(d.time ?? Math.max(15, Math.floor((u.cost * 63) / 100)), 'time', 1, 1000000)
      const makeFrames =
        structure && d.makeFrames && d.buildup && options.timing
          ? integer(d.makeFrames, 'makeFrames', 1, 9000)
          : 0
      const buildup = structure && d.buildup ? integer(d.buildup, 'buildup', 1, 9000) : 0
      const buildupTicks = makeFrames ? config('buildupTicks', buildup, 0, 9000) : buildup
      const power = integer(d.power ?? 0, 'power', -100000, 100000)
      products[id] = {
        ...(structure && (d.turretAnimX !== undefined || d.turretAnimY !== undefined)
          ? {
              turretAnimX: integer(d.turretAnimX ?? 0, 'turretAnimX', -1024, 1024),
              turretAnimY: integer(d.turretAnimY ?? 0, 'turretAnimY', -1024, 1024),
            }
          : {}),
        ...(muzzle
          ? {
              muzzle: {
                forward: integer(muzzle.forward, 'muzzle.forward', -4096, 4096),
                lateral: integer(muzzle.lateral, 'muzzle.lateral', -4096, 4096),
                height: integer(muzzle.height, 'muzzle.height', -4096, 4096),
              },
            }
          : {}),
        ...(unload
          ? {
              unload: {
                x: integer(unload.x, 'unload.x', 0, width - 1),
                y: integer(unload.y, 'unload.y', 0, height - 1),
              },
            }
          : {}),
        ...(pads.length ? { pads } : {}),
        ...(d.suppressionThreshold !== undefined
          ? {
              suppressionThreshold: integer(d.suppressionThreshold, 'suppression threshold', 0, 10000000),
            }
          : {}),
        ...(d.weight !== undefined ? { weight: integer(d.weight, 'weight', 0, 100000000) } : {}),
        ...(flag(d.crewed) ? { crewed: true } : {}),
        ...(flag(d.hoverAttack) ? { hoverAttack: true } : {}),
        ...(structure && d.gateTime ? { gateTime: integer(d.gateTime, 'gateTime', 1, 900) } : {}),
        ...(d.camouflageDelay
          ? { camouflageDelay: integer(d.camouflageDelay, 'camouflageDelay', 1, 9000) }
          : {}),
        ...(makeFrames
          ? {
              makeFrames,
              sellDelay: saleDelay(buildupTicks, makeFrames),
              buildup: constructionDelay(buildupTicks, makeFrames),
            }
          : buildup
            ? { buildup }
            : {}),
        ...(!structure && turnRate ? { turnRate: integer(turnRate, 'turnRate', 1, 128) } : {}),
        ...(jet
          ? {
              jumpjet: {
                height: integer(d.jumpjetHeight ?? jet.height, 'jumpjet.height', 1, 65536),
                ...(d.jumpjetCrash !== undefined || jet.crash !== undefined
                  ? { crash: integer(d.jumpjetCrash ?? jet.crash, 'jumpjet.crash', 0, 4096) }
                  : {}),
                ...(d.crashable !== undefined || jet.crashable !== undefined
                  ? { crashable: flag(d.crashable ?? jet.crashable) }
                  : {}),
                climb: integer(d.jumpjetClimb ?? jet.climb, 'jumpjet.climb', 1, 4096),
                acceleration: integer(jet.acceleration, 'jumpjet.acceleration', 1, 4096),
                turnRate: integer(jet.turnRate, 'jumpjet.turnRate', 1, 128),
                balloon: flag(d.balloonHover ?? jet.balloon),
              },
            }
          : {}),
        ...(vhpScan !== undefined ? { vhpScan } : {}),
        ...(d.radialFireSegments
          ? { radialFireSegments: integer(d.radialFireSegments, 'radialFireSegments', 1, 256) }
          : {}),
        ...(d.distributedFire ? { distributedFire: flag(d.distributedFire) } : {}),
        ...(d.fixedWing ? { fixedWing: flag(d.fixedWing) } : {}),
        ...(d.rollAngle !== undefined ? { rollAngle: integer(d.rollAngle, 'rollAngle', 0, 90) } : {}),
        ...(d.flightTurnRate !== undefined
          ? { flightTurnRate: integer(d.flightTurnRate, 'flightTurnRate', 1, 127) }
          : {}),
        ...(d.turretRate !== undefined
          ? { turretRate: integer(d.turretRate, 'turretRate', 1, 127) }
          : {}),
        ...(d.driveSteps ? { driveSteps: integer(d.driveSteps, 'driveSteps', 1, 1024) } : {}),
        ...(d.acceleration ? { acceleration: integer(d.acceleration, 'acceleration', 1, 1000) } : {}),
        ...(wing
          ? {
              airWing: {
                type: unit(wing.type),
                ...(wing.weapon ? { weapon: weapon(wing.weapon) } : {}),
                size: integer(wing.size, 'airWing.size', 1, 12),
                ...(wing.spacing !== undefined
                  ? { spacing: integer(wing.spacing, 'airWing.spacing', 1, 600) }
                  : {}),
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
        ...(d.guardRange !== undefined
          ? { guardRange: integer(d.guardRange, 'guardRange', 0, 256) }
          : {}),
        ...(d.scannerRange !== undefined
          ? { scannerRange: integer(d.scannerRange, 'scannerRange', 0, 256) }
          : {}),
        ...(d.bunkerable !== undefined ? { bunkerable: flag(d.bunkerable, true) } : {}),
        ...(d.hasStupidGuardMode !== undefined
          ? { hasStupidGuardMode: flag(d.hasStupidGuardMode, true) }
          : {}),
        ...(d.preventAttackMove !== undefined
          ? { preventAttackMove: flag(d.preventAttackMove, false) }
          : {}),
        ...(d.cloakingSpeed !== undefined
          ? { cloakingSpeed: integer(d.cloakingSpeed, 'cloakingSpeed', 1, 255) }
          : {}),
        sensors: integer(d.sensors ?? 0, 'sensors', 0, 64),
        ...(d.cloakRadiusInCells !== undefined
          ? { cloakRadiusInCells: integer(d.cloakRadiusInCells, 'cloakRadiusInCells', 0, 127) }
          : {}),
        ...(d.psychicDetectionRadius !== undefined
          ? { psychicDetectionRadius: integer(d.psychicDetectionRadius, 'psychicDetectionRadius', 0, 64) }
          : {}),
        ...(d.detectDisguiseRange !== undefined
          ? { detectDisguiseRange: integer(d.detectDisguiseRange, 'detectDisguiseRange', 0, 64) }
          : {}),
        group,
        width,
        height,
        ...(d.roofHeight !== undefined ? { roofHeight: integer(d.roofHeight, 'roofHeight', 0, 64) } : {}),
        solidRows: integer(d.solidRows ?? width, 'solidRows', 1, width),
        exit,
        faction,
        countries: ids(d.countries),
        ...(d.veteranCountries !== undefined ? { veteranCountries: ids(d.veteranCountries) } : {}),
        excluded: ids(d.excluded),
        producers,
        requires,
        bypass: ids(d.bypass),
        provides,
        ...(costBonus ? { costBonus } : {}),
        tech: integer(d.tech ?? (group === 'civilian' ? -1 : 1), 'tech', -1, 100),
        limit: integer(d.limit ?? 0, 'limit'),
        time: duration(ticks, production),
        ...(timing && production === 100 ? { factoryTiming: timing } : {}),
        power,
        // Only consumers stall on a brownout. Sentry Guns set Powered
        // but draw zero. An explicit negative map override changes this.
        powered: flag(d.powered) && (!options.timing || power < 0),
        gapRadius: integer(d.gapRadius ?? 0, 'gapRadius', 0, 50),
        anchor: flag(d.anchor, group === 'structure'),
        wallRange: integer(d.wallRange ?? 0, 'wallRange', 0, 32),
        ...(d.wallLevels !== undefined ? { wallLevels: integer(d.wallLevels, 'wallLevels', 2, 16) } : {}),
        adjacent: integer(d.adjacent ?? 2, 'adjacent', 0, 32),
        marine: flag(d.marine),
        capturable: flag(d.capturable, structure),
        ...(flag(d.needsEngineer) ? { needsEngineer: true } : {}),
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
        ...(d.slaveReload !== undefined
          ? { slaveReload: integer(d.slaveReload, 'slaveReload', 0, 1000000) }
          : {}),
        ...(d.deployFacing !== undefined
          ? { deployFacing: integer(d.deployFacing, 'deployFacing', 0, 7) }
          : {}),
        ...(d.harvestRate
          ? { harvestRate: duration(integer(d.harvestRate, 'harvestRate', 1), harvest) }
          : {}),
        regen: integer(d.regen ?? 500, 'regen', 1),
        storage: integer(d.storage ?? 0, 'storage', 0, 5000),
        size: integer(d.size ?? 1, 'size', 1, 1000),
        loadLimit: integer(d.loadLimit ?? 1, 'limit', 1, 1000),
        passengerMode: integer(d.passengerMode ?? 0, 'passengerMode', 0, 63),
        ...(d.openTransportWeapon !== undefined
          ? { openTransportWeapon: integer(d.openTransportWeapon, 'openTransportWeapon', 0, 1) }
          : {}),
        passengerWeapons: list(d.passengerWeapons).map(weapon),
        demolition: weapon(d.demolition),
        extraPower: integer(d.extraPower ?? (options.timing ? 0 : 100), 'extraPower', -100000, 100000),
        occupants: integer(d.occupants ?? 0, 'occupants', 0, 100),
        ...(d.explodes !== undefined ? { explodes: flag(d.explodes) } : {}),
        ...(flag(d.noRubbleArt) ? { noRubbleArt: true } : {}),
        ...(d.maxDebris || d.minDebris
          ? {
              minDebris: integer(d.minDebris ?? 0, 'minDebris', 0, 64),
              maxDebris: integer(d.maxDebris ?? 0, 'maxDebris', 0, 64),
            }
          : {}),
        ...(d.tireLimit ? { tireLimit: integer(d.tireLimit, 'tireLimit', 1, 64) } : {}),
        ...(d.debrisAnims !== undefined ? { debrisAnims: animationList(d.debrisAnims) } : {}),
        ...(d.explosions !== undefined ? { explosions: animationList(d.explosions) } : {}),
        deathWeapon: weapon(d.deathWeapon),
        deathPercent: integer(d.deathPercent ?? 100, 'death damage', 0, 10000),
        ...(d.dropType ? { dropType: unit(d.dropType) } : {}),
        dropCount: integer(d.dropCount ?? 0, 'drop count', 0, 32),
        ...(d.abilityKey ? { abilityKey: identifier(d.abilityKey) } : {}),
        ...(d.abilityPowered !== undefined ? { abilityPowered: flag(d.abilityPowered) } : {}),
        ...(d.planningSide !== undefined
          ? { planningSide: integer(d.planningSide, 'planningSide', 0, 2) }
          : {}),
        special,
        payload: weapon(d.payload),
        charge: integer(d.charge ?? 900, 'charge', 1, 90000),
        range: integer(d.range ?? 3, 'radius', 1, 32),
        ...(kit ? { kit } : {}),
        ...(flag(d.crawls) ? { crawls: true as const } : {}),
        ...(flag(d.fearless) ? { fearless: true as const } : {}),
        ...(flag(d.fraidyCat) ? { fraidyCat: true as const } : {}),
        ...(d.proneWindup !== undefined
          ? { proneWindup: integer(d.proneWindup, 'proneWindup', 0, 256) }
          : {}),
        ...(d.secondaryProneWindup !== undefined
          ? { secondaryProneWindup: integer(d.secondaryProneWindup, 'secondaryProneWindup', 0, 256) }
          : {}),
        secondary: weapon(d.secondary),
        antiAir: ids(d.antiAir).map(weapon),
        ...(d.occupySlot !== undefined ? { occupySlot: integer(d.occupySlot, 'occupySlot', 0, 1) } : {}),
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
        ...(deployment
          ? {
              deployment: {
                frames: integer(deployment.frames, 'deployment.frames', 3, 128),
                hold: integer(deployment.hold, 'deployment.hold', 1, 90),
                turnRate: integer(deployment.turnRate, 'deployment.turnRate', 1, 128),
              },
            }
          : {}),
        ...(d.deployFireDelay !== undefined
          ? { deployFireDelay: integer(d.deployFireDelay, 'deployFireDelay', 0, 900) }
          : {}),
        ...(d.fireCheckInterval !== undefined
          ? { fireCheckInterval: integer(d.fireCheckInterval, 'fireCheckInterval', 1, 600) }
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
          products[team.aircraft]?.ammo === (options.timing ? 1 : armaments[team.weapon]!.burst),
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
  const result: Strategy = {
    products,
    weapons: armaments,
    sides,
    crateDelay: config('crateDelay', 2700),
    crateMoney: config('crateMoney', 2000, 0),
    ...(options.timing || options.soloCrateMoney !== undefined
      ? { soloCrateMoney: config('soloCrateMoney', 5000, 0) }
      : {}),
    ...(options.timing || options.missileRotVariation !== undefined
      ? { missileRotVariation: config('missileRotVariation', 25, 0, 100) }
      : {}),
    ...(options.timing || options.cloakDelay !== undefined
      ? { cloakDelay: config('cloakDelay', 17, 0, 90000) }
      : {}),
    ...(options.timing || options.cloakingStages !== undefined
      ? { cloakingStages: config('cloakingStages', 9, 1, 255) }
      : {}),
    ...(options.timing || options.crateMinimum !== undefined
      ? { crateMinimum: config('crateMinimum', 1, 0, 256) }
      : {}),
    ...(options.timing || options.crateLimit !== undefined
      ? { crateLimit: config('crateLimit', 255, 0, 256) }
      : {}),
    ...(options.timing || options.crateRadius !== undefined
      ? { crateRadius: config('crateRadius', 3 * CELL, 0, 64 * CELL) }
      : {}),
    ...(options.timing || options.crateArmor !== undefined
      ? { crateArmor: config('crateArmor', 150, 1, 1000) }
      : {}),
    ...(options.timing || options.crateFirepower !== undefined
      ? { crateFirepower: config('crateFirepower', 200, 1, 1000) }
      : {}),
    ...(options.timing || options.crateSpeed !== undefined
      ? { crateSpeed: config('crateSpeed', 120, 1, 1000) }
      : {}),
    crateWeights: list(options.crateWeights ?? [10, 10, 10, 20, 10, 10, 20, 20]).map((v) =>
      integer(v, 'crate weight', 0, 10000),
    ),
    bridgeStrength: config('bridgeStrength', 1500, 0),
    ...(debris ? { debris } : {}),
    ...(options.defaultDeathWeapon ? { defaultDeathWeapon: weapon(options.defaultDeathWeapon) } : {}),
    ...(options.maxDamage !== undefined ? { maxDamage: config('maxDamage', 10000, 1, 1000000) } : {}),
    crashPercent: config('crashPercent', 50, 0, 1000),
    ...(options.currentStrengthDamage !== undefined
      ? { currentStrengthDamage: flag(options.currentStrengthDamage) }
      : {}),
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
    ...(options.controlDelay !== undefined ? { controlDelay: config('controlDelay', 45, 0, 1800) } : {}),
    ...(options.mutationFrames !== undefined
      ? { mutationFrames: config('mutationFrames', 60, 1, 1800) }
      : {}),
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
    spyBlackout: config('spyBlackout', 1000, 0),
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
    ...(options.timing !== undefined
      ? {
          timing: missionTiming(
            {
              ...obj(options.timing, 'timing'),
              ...(options.areaGuardRate !== undefined ? { areaGuardRate: options.areaGuardRate } : {}),
              ...(options.guardRate !== undefined ? { guardRate: options.guardRate } : {}),
            },
            harvest,
          ),
        }
      : {}),
    ...(options.timing || options.shipSinkingWeight !== undefined
      ? { shipSinkingWeight: config('shipSinkingWeight', 3000, 0, 100000000) }
      : {}),
    ...(options.timing || options.conditionRed !== undefined
      ? { conditionRed: config('conditionRed', 25, 0, 100) }
      : {}),
    ...(options.timing || options.conditionYellow !== undefined
      ? { conditionYellow: config('conditionYellow', 50, 0, 100) }
      : {}),
    refund: config('refund', 50, 0, 100),
    repairStep: config('repairStep', 8),
    repairDelay: config('repairDelay', 14),
    repairRate: config('repairRate', 15, 0, 100),
    unitRepairStep: config('unitRepairStep', 10),
    unitRepairDelay: config('unitRepairDelay', 8),
    unitRepairCost: config('unitRepairCost', 20, 0, 100),
    ...(options.timing || options.infantryRepairStep !== undefined
      ? { infantryRepairStep: config('infantryRepairStep', 20) }
      : {}),
    ...(options.timing || options.infantryRepairDelay !== undefined
      ? { infantryRepairDelay: config('infantryRepairDelay', 1) }
      : {}),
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
    prismDelay: config('prismDelay', 45, 0),
    prismMax: config('prismMax', 8, 0, 50),
    ...(options.prismDuration !== undefined
      ? { prismDuration: config('prismDuration', 15, 0, 9000) }
      : {}),
    multipleFactory: config('multipleFactory', 80, 1, 100),
    lowPowerMin: config('lowPowerMin', 50, 1, 100),
    lowPowerMax: config('lowPowerMax', 80, 1, 100),
    ...(options.crewEscape !== undefined ? { crewEscape: config('crewEscape', 0, 0, 100) } : {}),
    veteranRatio: config('veteranRatio', 3),
    veteranSpeed: config('veteranSpeed', 115),
    veteranDamage: config('veteranDamage', 125),
    veteranArmor: config('veteranArmor', 125),
    veteranRof: config('veteranRof', 80),
    purifierBonus: config('purifierBonus', 25, 0, 500),
    industrialCost: config('industrialCost', 75, 1, 100),
    drainDelay: config('drainDelay', 30),
    drainAmount: config('drainAmount', 30, 0),
    ...(options.timing || options.c4Delay !== undefined ? { c4Delay: config('c4Delay', 26, 0) } : {}),
    bombDelay: config('bombDelay', 450, 0),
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
    teams[id] = integer(assignments[id] ?? 0, 'team', 0, 8)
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
    ...(options.front !== undefined
      ? { front: frontRules(options.front, map, rules, teams, point) }
      : {}),
    ...(practice ? { practice: true } : {}),
    teams,
    obstacles,
    crates: flag(options.crates),
    ...(record(options.flightEdge)
      ? {
          flightEdge: {
            x: integer(options.flightEdge.x, 'flight edge x', -1024, 1024),
            y: integer(options.flightEdge.y, 'flight edge y', -1024, 1024),
            length: integer(options.flightEdge.length, 'flight edge length', 1, 1024),
          },
        }
      : {}),
    ...(options.computerPlayers !== undefined
      ? {
          computerPlayers: list(options.computerPlayers).map((v) => {
            const id = integer(v, 'computer player', 1)
            check(map.players.includes(id), 'INVALID_COMPUTER_PLAYER')
            return id
          }),
        }
      : {}),
    ...(options.cratePlayers !== undefined
      ? { cratePlayers: integer(options.cratePlayers, 'crate players', 1, 16) }
      : {}),
    ...(options.truckCrate !== undefined ? { truckCrate: flag(options.truckCrate) } : {}),
    ...(options.trainCrate !== undefined ? { trainCrate: flag(options.trainCrate) } : {}),
    ...(options.crateHouses !== undefined ? { crateHouses: ids(options.crateHouses) } : {}),
    ...(options.soloCrates !== undefined ? { soloCrates: flag(options.soloCrates) } : {}),
    ...(options.campaignSight !== undefined ? { campaignSight: flag(options.campaignSight) } : {}),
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
    ...(options.brokenBridges
      ? {
          brokenBridges: list(options.brokenBridges).map((k) =>
            integer(k, 'broken bridge', 0, map.width * map.height - 1),
          ),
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
