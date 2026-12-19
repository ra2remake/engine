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

function reward(w: GameWorld) {
  const weights = w.rules.strategy!.crateWeights
  const total = weights.reduce((sum, w) => w + sum, 0)
  if (!total) return 3
  let n = w.random.below('crates:contents', total)
  for (let i = 0; i < weights.length; i++) if ((n -= weights[i]!) < 0) return i
  return 3
}
function spawn(w: GameWorld, at: Point, type: number) {
  const crates = w.globals.economy!.crates,
    k = pointKey(w, at)
  if (crates[k] || Object.keys(crates).length >= 255) return
  crates[k] = { ...at, reward: type }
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
function collect(w: GameWorld, e: Actor, type: number) {
  const rules = w.rules.strategy!,
    p = position(e),
    h = house(w, e.owner)
  let amount = 0
  const credit = () => {
    amount = rules.crateMoney
    h.credits += amount
    h.passiveIncome += amount
  }
  const nearby = [...w.entities()].filter(
    (a) =>
      a.owner === e.owner && !building(spec(w, a)) && distanceSquared(position(a), p) <= (3 * CELL) ** 2,
  )
  const eco = w.globals.economy!
  function add(type: string) {
    const at = findExit(w, p, type, { width: 1, height: 1 }, 4)
    if (at) emitUnit(w, e.owner, type, at)
    return !!at
  }
  switch (type) {
    case 0:
      for (const a of nearby) service(a).armorBoost = 150
      break
    case 1:
      for (const a of nearby) service(a).attackBoost = 200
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
      for (const a of nearby) service(a).speedBoost = 120
      break
    case 6:
      for (const a of nearby) {
        if (!rules.products[a.type]!.trainable) continue
        const one = w.rules.units[a.type]!.cost * rules.veteranRatio
        service(a).xp = Math.min(one * 2, service(a).xp + one)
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
      if (!units.length || !add(units[w.random.below('crates:vehicle', units.length)]!)) credit()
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
  w.emit('crate:collected', { owner: e.owner, unit: labels[type]!, amount, ...p })
}
export function supplies(w: GameWorld) {
  const eco = w.globals.economy!,
    map = w.rules.map
  if (
    map.match!.crates &&
    w.tick % Math.max(1, Math.round(w.rules.strategy!.crateDelay / (map.match!.crateRate ?? 1))) === 0 &&
    Object.keys(eco.crates).length < w.state.players.length * 2
  ) {
    const busy = occupiedCells(w)
    for (let i = 0; i < 512; i++) {
      const at = { x: w.random.below('crates:x', map.width), y: w.random.below('crates:y', map.height) }
      const k = pointKey(w, at)
      if (!terrainSpeed(w.rules, 'fertile', at) || busy.has(k) || eco.deposits[k] || eco.crates[k])
        continue
      spawn(w, at, reward(w))
      break
    }
  }
  if (!Object.keys(eco.crates).length) return
  for (const e of w.entities()) {
    if (
      !e.owner ||
      e.parts.service?.lift ||
      building(spec(w, e)) ||
      w.rules.units[e.type]!.movement === 'air'
    )
      continue
    const k = pointKey(w, position(e)),
      crate = eco.crates[k]
    if (!crate) continue
    delete eco.crates[k]
    collect(w, e, crate.reward)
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
      run: (w, d) => spawn(w, { x: Number(d.x), y: Number(d.y) }, Number(d.reward)),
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
