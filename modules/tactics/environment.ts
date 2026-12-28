import { mayCollect, money, placeCrate, unspecified } from './crates.js'
import { depositsChanged } from './deposits.js'
import { earnExperience } from './veterancy.js'
import { transferBuilding } from './ownership.js'
import { radiationSite } from './radiation.js'
import { integer, check, identifier } from '../../packages/contracts/data.js'
import type { TacticsExtension } from './triggers.js'
import type { GameWorld, Actor, Point } from './model.js'
import { position, terrainSpeed, distanceSquared, CELL } from './model.js'
import {
  surface,
  building,
  emitUnit,
  findExit,
  house,
  occupiedCells,
  pointKey,
  ring,
  service,
  spec,
  tagged,
} from './base.js'
import { blast } from './effects.js'

// Native PowerupType order differs from the public field:crate IDs.
const nativeRewards = [3, 7, 2, 13, 15, 17, 18, 14, 4, 0, 5, 1, 16, 8, 6, 9, 10, 11, 12]
function reward(w: GameWorld) {
  const weights = w.rules.strategy!.crateWeights
  const total = weights.reduce((sum, w) => w + sum, 0)
  if (!total) return 3
  let n = w.random.below('crates:contents', total)
  if (w.rules.strategy!.timing) {
    for (const i of nativeRewards) if ((n -= weights[i] ?? 0) < 0) return i
  } else for (let i = 0; i < weights.length; i++) if ((n -= weights[i]!) < 0) return i
  return 3
}
const labels = [
  'armor',
  'firepower',
  'heal',
  'money',
  'reveal',
  'speed',
  'veteran',
  'unit',
  'shield',
  'storm',
  'gas',
  'ore',
  'reinforce',
  'cloak',
  'shroud',
  'explosion',
  'strike',
  'napalm',
  'squad',
]
function collect(w: GameWorld, e: Actor, type: number, p: Point, rolled: boolean) {
  const rules = w.rules.strategy!,
    h = house(w, e.owner)
  let recipient = e.owner
  let amount = 0
  let rewardUnit: string | undefined
  const credit = () => {
    amount = rules.crateMoney
    if (rules.timing) {
      // A named campaign money box pays SoloCrateMoney. A normal
      // money roll draws the configured base through base + 900.
      if (w.rules.map.match!.soloCrates) recipient = w.state.players[0]!
      amount =
        w.rules.map.match!.soloCrates && type === money && !rolled && (rules.soloCrateMoney ?? 5000) > 0
          ? (rules.soloCrateMoney ?? 5000)
          : amount + w.random.below('crates:money', 901)
    }
    const account = house(w, recipient)
    account.credits += amount
    account.passiveIncome += amount
  }
  const nearby = [...w.entities()].filter(
    (a) =>
      a.owner === e.owner &&
      !building(spec(w, a)) &&
      distanceSquared(position(a), p) <= (rules.crateRadius ?? 3 * CELL) ** 2,
  )
  const eco = w.globals.economy!
  function add(type: string) {
    const at = findExit(w, p, type, { width: 1, height: 1 }, 4)
    if (at) emitUnit(w, e.owner, type, at)
    return !!at
  }
  switch (type) {
    case 0:
      for (const a of nearby) service(a).armorBoost = rules.crateArmor ?? 150
      break
    case 1:
      for (const a of nearby) service(a).attackBoost = rules.crateFirepower ?? 200
      break
    case 2:
      for (const a of w.entities()) if (a.owner === e.owner) a.parts.health.hp = w.rules.units[a.type]!.hp
      break
    case 3:
      credit()
      break
    case 4:
      h.revealUntil = w.tick + 900
      break
    case 5:
      for (const a of nearby) service(a).speedBoost = rules.crateSpeed ?? 120
      break
    case 6:
      for (const a of nearby) {
        if (!rules.products[a.type]!.trainable) continue
        const one = w.rules.units[a.type]!.cost * rules.veteranRatio
        earnExperience(w.rules, a.type, service(a), one)
      }
      break
    case 7: {
      const units = Object.keys(rules.products).filter((k) => {
        const d = rules.products[k]!
        return (
          d.group === 'vehicle' &&
          d.tech >= 0 &&
          d.tech <= w.rules.map.match!.tech &&
          !d.limit &&
          tagged(w.rules, k, 'bonus-unit')
        )
      })
      const unit = units.length && units[w.random.below('crates:vehicle', units.length)]
      if (unit && add(unit)) rewardUnit = unit
      else credit()
      break
    }
    case 8:
      for (const actor of nearby) {
        service(actor).shieldUntil = w.tick + rules.shieldDuration
        delete service(actor).forceShield
      }
      break
    case 9:
      blast(w, p, 3, 250, e.id)
      break
    case 10:
      eco.hazards.push({ at: { ...p }, range: 3, damage: 20, until: w.tick + 180, source: e.id })
      break
    case 11: {
      const busy = occupiedCells(w)
      depositsChanged(eco.deposits)
      for (const at of ring(p)) {
        const key = pointKey(w, at)
        if (!busy.has(key) && !eco.deposits[key] && terrainSpeed(w.rules, 'fertile', at))
          eco.deposits[key] = { ...at, kind: 'ore', amount: rules.capacity }
      }
      break
    }
    case 12:
    case 18:
      for (let i = 0; i < 4; i++) add(rules.sides[h.faction]!.drop)
      break
    case 13:
      for (const a of nearby) service(a).cloak = true
      break
    case 14:
      h.revealUntil = 0
      h.shroudedAt = w.tick + 1
      eco.scans = eco.scans.filter((scan) => scan.owner !== e.owner)
      break
    case 15:
    case 16:
    case 17:
      blast(w, p, type === 16 ? 5 : 2, type === 16 ? 1000 : 500, e.id)
      break
  }
  w.emit('crate:collected', {
    owner: recipient,
    unit: labels[type]!,
    amount,
    ...(rewardUnit ? { rewardUnit } : {}),
    ...p,
  })
}
function scatter(w: GameWorld, count: number) {
  if (!count) return
  const eco = w.globals.economy!,
    map = w.rules.map
  const busy = occupiedCells(w)
  for (let j = 0; j < count; j++) {
    for (let i = 0; i < 512; i++) {
      const at = { x: w.random.below('crates:x', map.width), y: w.random.below('crates:y', map.height) }
      const k = pointKey(w, at)
      if (!terrainSpeed(w.rules, 'fertile', at) || busy.has(k) || eco.deposits[k] || eco.crates[k])
        continue
      placeCrate(w, at, w.rules.strategy!.timing ? unspecified : reward(w), true)
      break
    }
  }
}

export function supplies(w: GameWorld) {
  const eco = w.globals.economy!,
    match = w.rules.map.match!,
    cfg = w.rules.strategy!
  if (!cfg.timing) {
    if (
      match.crates &&
      w.tick % Math.max(1, Math.round(cfg.crateDelay / (match.crateRate ?? 1))) === 0 &&
      Object.keys(eco.crates).length < w.state.players.length * 2
    )
      scatter(w, 1)
    collectSupplies(w)
    return
  }
  if (!match.crates || match.soloCrates) return
  // 0x686965 clamps the number of human participants once at startup.
  if (!w.tick)
    scatter(w, Math.min(cfg.crateLimit ?? 255, Math.max(match.cratePlayers ?? 1, cfg.crateMinimum ?? 1)))
  let expired = 0
  for (const [key, c] of Object.entries(eco.crates))
    if (c.expires !== undefined && w.tick >= c.expires) {
      delete eco.crates[Number(key)]
      expired++
    }
  // 0x56BC37 and 0x481DB3 replace expired and collected boxes immediately.
  scatter(w, expired)
}

export function collectSupplies(w: GameWorld) {
  const eco = w.globals.economy!
  if (!Object.keys(eco.crates).length) return
  for (const e of w.entities()) {
    if (
      !e.owner ||
      !mayCollect(w, e.owner) ||
      e.parts.service?.lift ||
      building(spec(w, e)) ||
      w.rules.units[e.type]!.movement === 'air'
    )
      continue
    let k = pointKey(w, position(e))
    if (!eco.crates[k] && w.rules.strategy!.timing) {
      // A drive track crosses the previous center and reserves the next
      // square during one update (the pickup precedes physical entry).
      const step = e.parts.motor.next
      const s = service(e)
      if (step && !step.under) k = pointKey(w, step)
      else if (s.driveCarry !== undefined && s.driveCarry >= 0 && s.route.length) k = s.route[0]!
    }
    const crate = eco.crates[k]
    if (!crate) continue
    delete eco.crates[k]
    if (w.rules.strategy!.timing && w.rules.map.match!.crates && !w.rules.map.match!.soloCrates)
      scatter(w, 1)
    const rolled = crate.reward === unspecified
    collect(w, e, rolled ? reward(w) : crate.reward, { x: crate.x, y: crate.y }, rolled)
  }
}

// The importer maps a safe subset of map actions onto the same public
// registry that other content packs use. No original script is evaluated.
export const environment: TacticsExtension = {
  id: 'environment:actions',
  version: '1',
  events: {
    'clock:delay': {
      parse(d) {
        const min = integer(d.min, 'min delay', 0, 10000000)
        return { min, max: integer(d.max ?? min, 'max delay', min, 10000000) }
      },
      matches: () => true,
    },
    'building:entered': {
      parse: (d, { map }) => ({
        x: integer(d.x, 'x', 0, map.width - 1),
        y: integer(d.y, 'y', 0, map.height - 1),
      }),
      matches: (args, e) => e.data.x === args.x && e.data.y === args.y,
    },
  },
  actions: {
    'field:patrol': {
      parse(d, { map, units }) {
        const unit = identifier(d.unit)
        check(units[unit]?.speed, 'UNKNOWN_PATROL_UNIT')
        return {
          team: identifier(d.team),
          limit: integer(d.limit, 'patrol limit', 1, 100),
          unit,
          x: integer(d.x, 'x', 0, map.width - 1),
          y: integer(d.y, 'y', 0, map.height - 1),
          tx: integer(d.tx, 'tx', 0, map.width - 1),
          ty: integer(d.ty, 'ty', 0, map.height - 1),
          wait: integer(d.wait, 'wait', 0, 9000),
          back: integer(d.back, 'back', 0, 9000),
          create: d.create === true,
          exit: d.exit === true,
          panic: d.panic === true,
        }
      },
      run(w, d) {
        const unit = String(d.unit),
          team = String(d.team),
          from = { x: Number(d.x), y: Number(d.y) },
          to = { x: Number(d.tx), y: Number(d.ty) }
        const movement = w.rules.units[unit]!.movement
        let candidate: Actor | undefined,
          active = 0,
          total = 0
        for (const e of w.entities()) {
          if (e.owner) continue
          const route = service(e).patrol
          if (route && ++total >= 128) return
          if (e.type !== unit) continue
          if (route?.team === team && ++active >= Number(d.limit)) return
          if (
            !route &&
            (!candidate ||
              distanceSquared(from, position(e)) < distanceSquared(from, position(candidate)))
          )
            candidate = e
        }
        const busy = occupiedCells(w),
          rules = surface(w)
        function closest(p: Point) {
          for (let i = 0; i <= 16; i++)
            for (const at of i ? ring(p, 1, 1, i) : [p])
              if (terrainSpeed(rules, movement, at) && !busy.has(pointKey(w, at))) return at
          return undefined
        }
        const origin = closest(from),
          target = closest(to)
        if (!target || !origin) return
        const e = d.create ? emitUnit(w, 0, unit, origin) : candidate
        if (e)
          service(e).patrol = {
            team,
            origin,
            target,
            exit: !!d.exit,
            panic: !!d.panic,
            wait: Number(d.wait),
            back: Number(d.back),
            returning: false,
            resume: w.tick,
          }
      },
    },
    'field:crate': {
      parse: (d, { map }) => ({
        x: integer(d.x, 'x', 0, map.width - 1),
        y: integer(d.y, 'y', 0, map.height - 1),
        reward: integer(d.reward, 'reward', 0, 18),
      }),
      run: (w, d) => placeCrate(w, { x: Number(d.x), y: Number(d.y) }, Number(d.reward)),
    },
    'field:hazard': {
      parse(d, { map }) {
        check(d.kind === 'storm' || d.kind === 'radiation', 'INVALID_HAZARD')
        return {
          kind: d.kind,
          ...(d.weapon ? { weapon: identifier(d.weapon) } : {}),
          x: integer(d.x, 'x', 0, map.width - 1),
          y: integer(d.y, 'y', 0, map.height - 1),
          radius: integer(d.radius, 'hazard range', 1, 32),
          duration: integer(d.duration ?? 1, 'hazard duration', 1, 100000),
          damage: integer(d.damage, 'hazard damage', 1, 5000),
        }
      },
      run(w, d) {
        const at = { x: Number(d.x), y: Number(d.y) },
          range = Number(d.radius),
          damage = Number(d.damage)
        if (d.kind === 'storm') {
          blast(w, at, range, damage, 0)
          return
        }
        if (typeof d.weapon === 'string' && w.rules.strategy!.weapons[d.weapon]?.radiation) {
          radiationSite(w, at, d.weapon, 0)
          return
        }
        w.globals.economy!.hazards.push({
          at,
          range,
          source: 0,
          until: w.tick + Number(d.duration),
          damage,
        })
      },
    },
  },
}

export const siteActions: TacticsExtension = {
  id: 'environment:sites',
  version: '1',
  events: {
    'site:changed': {
      parse(d, { map }) {
        check(Array.isArray(d.sites) && d.sites.length > 0 && d.sites.length <= 64, 'INVALID_SITES')
        return {
          ...Object.fromEntries(
            d.sites.map((k) => ['cell' + integer(k, 'site', 0, map.width * map.height - 1), true]),
          ),
          width: map.width,
          capture: d.capture === true,
          spy: d.spy === true,
        }
      },
      matches(args, e) {
        const kind = e.data.change
        return (
          (kind === 'destroy' ||
            (kind === 'capture' && args.capture === true) ||
            (kind === 'spy' && args.spy === true)) &&
          args['cell' + (Number(e.data.x) + Number(e.data.y) * Number(args.width))] === true
        )
      },
    },
  },
  actions: {
    'field:transfer': {
      parse(d, { map }) {
        const owner = integer(d.owner, 'owner', 0, 16)
        check(!owner || map.players.includes(owner), 'UNKNOWN_OWNER')
        return { x: integer(d.x, 'x', 0, map.width - 1), y: integer(d.y, 'y', 0, map.height - 1), owner }
      },
      run(w, d) {
        if (!d.owner || !w.rules.strategy) return
        for (const entity of w.entities()) {
          const p = position(entity)
          if (p.x !== d.x || p.y !== d.y || !building(spec(w, entity))) continue
          if (entity.owner !== d.owner) transferBuilding(w, entity, Number(d.owner))
          return
        }
      },
    },
  },
}
