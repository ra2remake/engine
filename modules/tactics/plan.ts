import type { Scalar } from '../../packages/contracts/data.js'
import type { PlayerIntent } from '../../packages/contracts/protocol.js'
import type { ReadRules } from './model.js'
import type { entryAction } from './interaction.js'

// Plans use the same flat scalar input protocol as direct commands. The
// actor, player, tick and sequence belong to the envelope, never a step.
const argumentsByType = {
  'order:move': ['x', 'y'],
  'order:advance': ['x', 'y'],
  'order:attack': ['target', 'force'],
  'order:bombard': ['x', 'y', 'obstacle'],
  'order:follow': ['target'],
  'order:stop': [],
  'order:guard': [],
  'order:rally': ['x', 'y'],
  'order:repair': [],
  'order:sell': [],
  'order:unload': [],
  'order:deploy': ['deployed'],
  'order:harvest': ['x', 'y'],
  'order:return': [],
  'order:disguise': ['target'],
  'order:enter': ['target'],
  'order:special': ['x', 'y', 'fromX', 'fromY'],
} as const

export const maxPlanSteps = 256
type Kind = keyof typeof argumentsByType
type Arg = (typeof argumentsByType)[Kind][number]
type Args = { [k in Arg]?: k extends 'force' | 'obstacle' | 'deployed' ? boolean : number }

export interface PlanStep {
  type: Kind
  args: Args
}
export interface UnitPlan {
  active: PlanStep | null
  remaining: PlanStep[]
  started: number
}

function known(type: unknown): type is Kind {
  return typeof type === 'string' && Object.hasOwn(argumentsByType, type)
}
export function planStep(type: string, payload: PlayerIntent['payload']): PlanStep | undefined {
  if (!known(type)) return
  const args: Args = {}
  for (const key of argumentsByType[type]) {
    const value = payload[key]
    if (key === 'deployed' || key === 'force' || key === 'obstacle') {
      if (value === undefined || value === null) continue
      if (typeof value !== 'boolean') return
      args[key] = value
    } else {
      if (
        (key === 'fromX' || key === 'fromY' || type === 'order:harvest') &&
        (value === undefined || value === null)
      )
        continue
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (key === 'target' ? 1 : 0))
        return
      args[key] = value
    }
  }
  if (
    (args.x === undefined) !== (args.y === undefined) ||
    (args.fromX === undefined) !== (args.fromY === undefined)
  )
    return
  return { type, args }
}
export function encodePlan(steps: readonly PlanStep[]) {
  const result: Scalar[] = []
  for (const { type, args } of steps) {
    result.push(type)
    for (const key of argumentsByType[type]) result.push(args[key] ?? null)
  }
  return result
}
export function decodePlan(data: unknown) {
  if (!Array.isArray(data) || !data.length) return
  const result: PlanStep[] = []
  let cursor = 0
  while (cursor < data.length) {
    const type: unknown = data[cursor++]
    if (!known(type) || result.length >= maxPlanSteps) return
    const args: Record<string, Scalar> = {}
    for (const key of argumentsByType[type]) {
      if (cursor >= data.length) return
      args[key] = data[cursor++]
    }
    const step = planStep(type, args)
    if (!step) return
    result.push(step)
  }
  return result
}

export type Continuation = 'normal' | 'last' | 'passenger'
export function continuation(
  rules: ReadRules,
  unit: string,
  step: PlanStep,
  target?: string,
  action?: ReturnType<typeof entryAction>,
): Continuation {
  if (step.type === 'order:sell') return 'last'
  if (step.type === 'order:enter') {
    if (action === 'load') return 'passenger'
    if (action && ['bridge', 'repair', 'capture', 'spy', 'grind'].includes(action)) return 'last'
  }
  if (step.type === 'order:attack' || step.type === 'order:bombard') {
    const def = rules.units[unit]!
    if (def.tags.includes('suicide')) return 'last'
    if (
      target &&
      def.weapons.some((id) => {
        const effect = rules.strategy!.weapons[id]?.effect
        const group = rules.strategy!.products[target]!.group
        return (
          (effect === 'squid' && group === 'naval') ||
          (effect === 'infest' && (group === 'vehicle' || group === 'naval'))
        )
      })
    )
      return 'last'
  }
  return 'normal'
}
