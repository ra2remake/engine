import { allied } from './model.js'
import { environment, siteActions } from './environment.js'
import { surface, house, spec, tagged } from './base.js'
import { defeatHouse, disengage } from './battle-combat.js'
import { check, identifier, integer } from '../../packages/contracts/data.js'
import { triggerRegistry } from '../../packages/mod-api/triggers.js'
import type { TriggerExtension } from '../../packages/mod-api/triggers.js'
import type { EventFields, SimEvent } from '../../packages/contracts/protocol.js'
import type { System } from '../../packages/simulation/world.js'
import type { GameWorld, Tactics, Board, Rules } from './model.js'
import { same, spawnUnit, terrainSpeed } from './model.js'

type Context = { map: Board; units: Rules['units'] }
export type TacticsExtension = TriggerExtension<Context, GameWorld>
export type TriggerRegistry = ReturnType<typeof triggerRegistry<Context, GameWorld>>
function player(value: unknown, ctx: Context, on: string) {
  if (value === 'event.owner') {
    check(!on.startsWith('clock:'), 'PERIOD_HAS_NO_OWNER')
    return value
  }
  const id = integer(value, 'player', 1)
  check(ctx.map.players.includes(id), 'UNKNOWN_PLAYER ' + id)
  return id
}
function capture(args: Readonly<EventFields>, e: SimEvent) {
  const value = args.player === 'event.owner' ? e.data.owner : args.player
  return { ...args, player: integer(value, 'event.owner', 1) }
}

const builtin: TacticsExtension = {
  id: 'objectives:base',
  version: '1',
  events: {
    'unit:destroyed': { parse: () => ({}), matches: () => true },
    'zone:entered': {
      parse(d, { map }) {
        const zone = identifier(d.zone)
        check(map.zones[zone], 'UNKNOWN_ZONE ' + zone)
        return { zone }
      },
      matches: (d, e) => e.data.zone === d.zone,
    },
    'clock:period': {
      parse: (d) => ({ every: integer(d.every, 'period', 1) }),
      matches: (d, e) => (e.tick + 1) % Number(d.every) === 0,
    },
  },
  conditions: {
    tag: {
      parse(d, _ctx, on) {
        check(!on.startsWith('clock:'), 'PERIOD_HAS_NO_ENTITY')
        return { tag: identifier(d.tag) }
      },
      test: (w, d, e) =>
        typeof e.data.unit === 'string' && !!w.rules.units[e.data.unit]?.tags.includes(String(d.tag)),
    },
    owner: {
      parse(d, ctx, on) {
        check(!on.startsWith('clock:'), 'PERIOD_HAS_NO_OWNER')
        return { player: player(integer(d.player, 'player'), ctx, on) }
      },
      test: (_w, d, e) => e.data.owner === d.player,
    },
    variable: {
      parse: (d) => ({ key: identifier(d.key), equals: integer(d.equals, 'equals') }),
      test: (w, d) => (w.globals.flags[String(d.key)] ?? 0) === d.equals,
    },
  },
  actions: {
    score: {
      parse: (d, ctx, on) => ({
        player: player(d.player, ctx, on),
        amount: integer(d.amount, 'amount', 1),
      }),
      capture,
      run(w, data) {
        const id = integer(data.player, 'player', 1)
        const score = integer(w.globals.scores[id]! + integer(data.amount, 'amount', 1), 'score')
        w.globals.scores[id] = score
        w.emit('objective:scored', { player: id, score })
      },
    },
    set: {
      parse: (d) => ({ key: identifier(d.key), value: integer(d.value, 'value') }),
      run(w, data) {
        w.globals.flags[identifier(data.key)] = integer(data.value, 'value')
      },
    },
    toggle: {
      parse(d) {
        check(typeof d.enabled === 'boolean', 'INVALID_TOGGLE')
        return { rule: identifier(d.rule), enabled: d.enabled }
      },
      run(w, data) {
        check(typeof data.enabled === 'boolean', 'INVALID_TOGGLE')
        w.globals.triggers[identifier(data.rule)]!.enabled = data.enabled
      },
    },
    spawn: {
      parse(d, ctx, on) {
        const unit = identifier(d.unit)
        check(ctx.units[unit], 'UNKNOWN_UNIT ' + unit)
        return {
          unit,
          player: player(d.player, ctx, on),
          x: integer(d.x, 'x', 0, ctx.map.width - 1),
          y: integer(d.y, 'y', 0, ctx.map.height - 1),
        }
      },
      capture,
      run(w, data) {
        const type = identifier(data.unit),
          owner = integer(data.player, 'player', 1)
        const x = integer(data.x, 'x'),
          y = integer(data.y, 'y')
        const at = { x, y }
        let blocked = !terrainSpeed(surface(w), w.rules.units[type]!.movement, at)
        if (!blocked)
          for (const e of w.entities())
            if (same(e.parts.position, at)) {
              blocked = true
              break
            }
        if (blocked) {
          w.emit('objective:blocked', { unit: type, owner, x, y })
          return
        }
        const entity = spawnUnit(w, { type, owner, x, y })
        w.emit('unit:spawned', { entity: entity.id, unit: type, owner, x, y })
      },
    },
    end: {
      parse: (d, ctx, on) => ({ player: player(d.player, ctx, on) }),
      capture,
      run(w, data) {
        if (!w.rules.map.match?.practice) w.globals.winners.push(integer(data.player, 'player', 1))
      },
    },
  },
}
export const registerTriggers = (...extra: TacticsExtension[]) => triggerRegistry([builtin, ...extra])
export const standardTriggers = registerTriggers()
export const battleTriggers = registerTriggers(environment)
// Keep the original registry fingerprint for maps without site events or transfers.
export const siteTriggers = registerTriggers(environment, siteActions)
type Rule = GameWorld['rules']['map']['triggers'][number]
function indexTriggers(triggers: readonly Rule[]) {
  const events = new Map<string, Rule[]>(),
    delays = new Map<string, Rule[]>(),
    periods = new Set<number>()
  for (const rule of triggers) {
    const { type, args } = rule.on
    let list = events.get(type)
    if (!list) events.set(type, (list = []))
    list.push(rule)
    if (type === 'clock:delay') delays.set(rule.id, [rule])
    if (type === 'clock:period') periods.add(Number(args.every))
  }
  return { events, delays, periods: [...periods] }
}
export function triggerSystem(registry: TriggerRegistry): System<Tactics> {
  const plans = new WeakMap<readonly Rule[], ReturnType<typeof indexTriggers>>()
  const actions: NonNullable<System<Tactics>['actions']> = {}
  for (const [id, run] of Object.entries(registry.handlers)) {
    Object.assign(actions, { [id]: (w: GameWorld, a: { data: EventFields }) => run(w, a.data) })
  }
  return {
    id: 'objectives:events',
    version: registry.fingerprint,
    after: ['combat:resolve'],
    actions,
    update(w) {
      const triggers = w.rules.map.triggers
      if (!triggers.length) return
      let plan = plans.get(triggers)
      if (!plan) plans.set(triggers, (plan = indexTriggers(triggers)))
      if (plan.periods.some((every) => (w.tick + 1) % every === 0)) w.emit('clock:period')
      for (const rule of plan.events.get('clock:delay') ?? []) {
        const state = w.globals.triggers[rule.id]!
        if (!state.enabled || (rule.once && state.count)) {
          delete state.due
          continue
        }
        if (state.due === undefined) {
          const { min, max } = rule.on.args
          state.due =
            w.tick +
            Number(min) +
            (max === min ? 0 : w.random.below('clock:delay', Number(max) - Number(min) + 1))
        }
        if (w.tick >= state.due) {
          delete state.due
          w.emit('clock:delay', { rule: rule.id })
        }
      }
      for (const e of w.events.slice()) {
        const matches =
          e.type === 'clock:delay'
            ? typeof e.data.rule === 'string'
              ? plan.delays.get(e.data.rule)
              : undefined
            : plan.events.get(e.type)
        if (!matches) continue
        for (const trigger of matches) {
          const state = w.globals.triggers[trigger.id]!
          if (!state.enabled || (state.count && trigger.once) || !registry.matches(trigger.on, e))
            continue
          if (!trigger.when.every((c) => registry.test(w, c, e))) continue
          state.count++
          for (const action of trigger.actions)
            w.schedule(trigger.delay, action.type, registry.capture(action, e))
        }
      }
    },
  }
}

export const victory = {
  id: 'objectives:victory',
  version: '1',
  after: ['objectives:events'],
  update(w, keepWalls = false) {
    const { players, scoreLimit, eliminate } = w.rules.map
    const claims = new Set(w.globals.winners)
    if (scoreLimit > 0) for (const p of players) if (w.globals.scores[p]! >= scoreLimit) claims.add(p)
    if (claims.size) {
      w.state.outcome = {
        winner: claims.size === 1 ? [...claims][0]! : null,
        reason: claims.size === 1 ? 'objective' : 'draw',
      }
    } else if (eliminate) {
      // Once a house has a qualifying survivor, further units cannot
      // change this pass. Keep the original first-survivor order.
      const survivors = () => {
        const alive = new Set<number>()
        const front = w.rules.map.match?.front
        if (front) {
          // A whole team survives exactly as long as one of its base buildings.
          // Player depots, captured sites and surviving troops never count.
          for (const e of w.roster()) {
            if (!e.owner || alive.has(e.owner) || !front.bases.some((b) => b.owner === e.owner)) continue
            if (keepWalls && tagged(w.rules, e.type, 'wall')) continue
            const group = spec(w, e).group
            if (group === 'structure' || group === 'defense')
              for (const id of players) if (allied(w.rules, id, e.owner)) alive.add(id)
            if (alive.size === players.length) break
          }
          return alive
        }
        for (const e of w.roster()) {
          if (alive.has(e.owner)) continue
          if (w.rules.strategy) {
            if (
              !e.owner ||
              e.parts.missile ||
              e.parts.service?.wing ||
              e.parts.service?.sortie?.caller ||
              house(w, e.owner).eliminated
            )
              continue
            const d = spec(w, e)
            if (
              d.group === 'civilian' ||
              tagged(w.rules, e.type, 'insignificant') ||
              (keepWalls && tagged(w.rules, e.type, 'wall'))
            )
              continue
            if (
              w.rules.map.match!.shortGame &&
              d.group !== 'structure' &&
              d.group !== 'defense' &&
              !tagged(w.rules, e.type, 'mcv')
            )
              continue
          }
          alive.add(e.owner)
          if (w.rules.strategy && alive.size === players.length) break
        }
        return alive
      }
      let alive = survivors()
      if (w.rules.strategy) {
        // A defeated house can take the last enemy building with it.
        // Re-evaluate survivors after each wave before declaring a winner.
        for (;;) {
          const defeated = players.filter((id) => !alive.has(id) && !house(w, id).eliminated)
          for (const id of defeated) {
            house(w, id).eliminated = true
            w.emit('player:defeated', { owner: id })
          }
          for (const id of defeated) defeatHouse(w, id, keepWalls)
          disengage(w)
          if (!defeated.length) break
          alive = survivors()
        }
      }
      const first = players.find((id) => alive.has(id))
      if (first === undefined) w.state.outcome = { winner: null, reason: 'draw' }
      else if ([...alive].every((id) => allied(w.rules, first, id))) {
        const winners = players.filter((id) => allied(w.rules, id, first))
        w.state.outcome =
          winners.length > 1
            ? { winner: winners[0]!, winners, reason: 'alliance' }
            : { winner: first, reason: 'elimination' }
      }
    }
    if (w.state.outcome)
      w.emit('game:ended', { winner: w.state.outcome.winner, reason: w.state.outcome.reason })
  },
} satisfies System<Tactics>

// Practice belongs to the skirmish rules. Scenarios without that module
// retain their original objectives, version fingerprint and replay history.
export const legacyBattleVictory: System<Tactics> = {
  ...victory,
  version: '2',
  update(w) {
    if (!w.rules.map.match?.practice) victory.update(w)
  },
}

export const battleVictory: System<Tactics> = {
  ...legacyBattleVictory,
  version: '3',
  update(w) {
    if (!w.rules.map.match?.practice) victory.update(w, true)
  },
}
