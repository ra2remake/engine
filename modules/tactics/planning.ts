import type { Command } from '../../packages/contracts/protocol.js'
import type { System } from '../../packages/simulation/world.js'
import { arrived, service, spec, tagged } from './base.js'
import { inside, position, stop } from './model.js'
import type { Actor, GameWorld, Tactics } from './model.js'
import { navigationCommands } from './navigation.js'
import { action, operationCommands } from './operations.js'
import { crushable } from './occupation.js'
import { continuation, decodePlan, planStep } from './plan.js'
import type { PlanStep, UnitPlan } from './plan.js'
import { legacyQueue, owned } from './production.js'
import { canSee } from './targeting.js'

type Handler = (w: GameWorld, c: Command) => string | null
const handlers = { ...navigationCommands, ...operationCommands }
const needsGround = (type: string) => type === 'order:enter' || type === 'order:deploy'

// A parachutist reserves a landing cell long before reaching it. Keep a
// ground interaction as an ordinary pending plan so it cannot reserve an
// entrance, capture a structure or deploy a weapon during the descent.
function afterLanding(w: GameWorld, e: Actor, steps: PlanStep[]): string | null {
  const step = steps[0]!
  if (step.type === 'order:enter') {
    const target = w.get(step.args.target!)
    if (!target || !canSee(w, e.owner, target) || !action(w, e, target)) return 'CANNOT_ENTER'
  } else {
    const d = spec(w, e)
    if (!d.deploy && !d.alternate && !tagged(w.rules, e.type, 'deployable')) return 'CANNOT_DEPLOY'
  }
  stop(e)
  const s = service(e)
  delete s.guard
  s.mission = null
  s.plan = { active: null, remaining: steps, started: w.tick }
  return null
}

// A successful manual order replaces only this unit's unfinished plan. Clear
// before dispatch so a transformation cannot inherit the cancelled tail.
function direct(handler: Handler): Handler {
  return (w, c) => {
    const e = owned(w, c)
    if (!e) return 'INVALID_ACTOR'
    const s = service(e),
      previous = s.plan
    if ((s.droppingUntil ?? 0) > w.tick && needsGround(c.type)) {
      const step = planStep(c.type, c.payload)
      if (!step) return c.type === 'order:enter' ? 'CANNOT_ENTER' : 'CANNOT_DEPLOY'
      return afterLanding(w, e, [step])
    }
    if (previous) delete s.plan
    const guard = s.guard
    delete s.guard
    const error = handler(w, c)
    if (error && guard !== undefined) s.guard = guard
    if (error && previous) s.plan = previous
    return error
  }
}
function begin(w: GameWorld, e: Actor, step: PlanStep, remaining: PlanStep[], sequence: number) {
  const s = service(e)
  delete s.guard
  if (remaining.length) s.plan = { active: step, remaining, started: w.tick }
  else delete s.plan
  return handlers[step.type](w, {
    type: step.type,
    payload: { entity: e.id, ...step.args },
    playerId: e.owner,
    tick: w.tick,
    sequence,
  })
}

function submit(w: GameWorld, c: Command) {
  const e = owned(w, c)
  if (!e) return 'INVALID_ACTOR'
  const steps = decodePlan(c.payload.steps)
  if (!steps) return 'INVALID_PLAN'
  // Check the complete envelope before committing the first order. Recheck
  // live ownership, visibility and eligibility in the ordinary handlers
  // again as each step starts. There is no second command authority.
  for (const [i, step] of steps.entries()) {
    const { x, y, fromX, fromY, target, force } = step.args
    if (
      (x !== undefined && !inside(w.rules.map, { x, y: y! })) ||
      (fromX !== undefined && !inside(w.rules.map, { x: fromX, y: fromY! }))
    )
      return 'INVALID_PLAN'
    const b = target && w.get(target)
    if (target && (!b || !canSee(w, e.owner, b, undefined, undefined, force))) return 'INVALID_TARGET'
    const limit = continuation(
      w.rules,
      e.type,
      step,
      b ? b.type : undefined,
      b && step.type === 'order:enter' ? action(w, e, b) : undefined,
    )
    if (limit === 'last' && i + 1 < steps.length) return 'PLAN_CONSUMED'
    if (limit === 'passenger' && i + 2 < steps.length) return 'PLAN_PASSENGER'
  }
  const s = service(e),
    old = s.plan
  if ((s.droppingUntil ?? 0) > w.tick && needsGround(steps[0]!.type)) return afterLanding(w, e, steps)
  const error = begin(w, e, steps[0]!, steps.slice(1), c.sequence)
  if (error) {
    if (old) s.plan = old
    else delete s.plan
  }
  return error
}

function busy(w: GameWorld, e: Actor, plan: UnitPlan) {
  const s = service(e),
    m = s.mission,
    o = e.parts.order
  if (
    plan.started >= w.tick ||
    s.lift ||
    s.yielding ||
    s.disabledUntil > w.tick ||
    (s.droppingUntil ?? 0) > w.tick ||
    s.frozenUntil > w.tick ||
    (s.buildUntil ?? 0) > w.tick ||
    (s.takeoff?.end ?? 0) > w.tick
  )
    return true
  if (!plan.active) return false
  switch (plan.active.type) {
    case 'order:unload':
      return m?.kind === 'unload'
    case 'order:guard':
      return !!s.guard
    case 'order:move':
      return o.kind === 'move' || m?.kind === 'exit'
    case 'order:advance':
      return spec(w, e).preventAttackMove ? o.kind === 'move' : m?.kind === 'advance'
    case 'order:attack':
      return (
        (o.kind === 'attack' && !s.automatic && o.target === plan.active.args.target && s.blocked < 6) ||
        m?.kind === 'rearm'
      )
    case 'order:bombard':
      return o.kind === 'bombard' || m?.kind === 'rearm'
    case 'order:follow': {
      if (m?.kind !== 'escort') return false
      const b = w.get(m.target)
      if (b && (!arrived(w, e, b) || crushable(w, e, b))) return true
      stop(e)
      s.mission = null
      return false
    }
    case 'order:harvest':
    case 'order:return':
      return m?.kind === 'gather'
    case 'order:disguise':
      return m?.kind === 'kit'
    case 'order:enter':
      return (
        m?.kind === 'kit' ||
        m?.kind === 'enter' ||
        m?.kind === 'rearm' ||
        m?.kind === 'gather' ||
        m?.kind === 'service'
      )
    case 'order:repair':
      return s.repairing && e.parts.health.hp < w.rules.units[e.type]!.hp
    default:
      return false
  }
}
function advance(w: GameWorld, e: Actor, plan: UnitPlan) {
  if (busy(w, e, plan)) return
  const s = service(e)
  // Repeated activations of a rechargeable ability wait for the next charge.
  if (plan.remaining[0]?.type === 'order:special' && s.charge < spec(w, e).charge) return
  const step = plan.remaining.shift()!
  const error = begin(w, e, step, plan.remaining, w.state.sequence[e.owner] ?? 0)
  if (error) {
    // A target may have disappeared. Skip only this step, at most one
    // dispatch per actor per tick, so no malformed plan can spin.
    if (s.plan) s.plan.active = null
    w.emit('plan:skipped', { owner: e.owner, unit: e.type, ...position(e) }, [e.owner])
  }
}

export const planning: System<Tactics> = {
  id: 'strategy:plans',
  version: '2',
  commands: {
    ...Object.fromEntries(
      Object.entries(handlers).map(([kind, handler]) => [
        kind,
        kind.startsWith('order:') ? direct(handler) : handler,
      ]),
    ),
    'order:plan': submit,
  },
  update(w) {
    for (const e of w.entities()) {
      const plan = e.parts.service?.plan
      if (plan) advance(w, e, plan)
    }
  },
}

export const legacyPlanning: System<Tactics> = {
  ...planning,
  version: '1',
  commands: { ...planning.commands, 'build:queue': legacyQueue },
}
