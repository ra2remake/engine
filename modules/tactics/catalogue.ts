import type { DeepReadonly } from '../../packages/contracts/data.js'
import type { ReadRules } from './model.js'
import type { House } from './strategy.js'
import { lanes, priceGroups } from './strategy.js'
import type { Network } from './base.js'
import { price, requirements } from './base.js'

interface Options {
  available: string[]
  prices: Record<string, number>
  locked: Record<string, string>
}

// Inputs to requirements() and price() that can change during play.
// Include counts and lengths so different lane boundaries cannot alias.
// Do not retain networks (their factories point at live entities).
function dependencies(own: DeepReadonly<House>, grid: Network) {
  const data: (string | number)[] = [
    own.country,
    own.faction,
    grid.aircraft,
    grid.pads,
    grid.providers.size,
  ]
  if (grid.costBonus)
    for (const plant of grid.costBonus) for (const group of priceGroups) data.push(plant[group])
  for (const token of grid.providers) data.push(token)
  data.push(grid.counts.size)
  for (const [id, n] of grid.counts) data.push(id, n)
  for (const lane of lanes) {
    const plants = grid.factories.get(lane)
    data.push(plants?.length ?? 0)
    if (plants) for (const actor of plants) data.push(actor.type)
    const queue = own.queues[lane]
    data.push(queue.length)
    for (const item of queue) data.push(item.type)
  }
  return data
}

// One immutable ruleset and one last answer per seat. Orders themselves
// always call the authority's current requirements, even on a cache hit.
export function catalogue(rules: ReadRules, bonusPricing = true) {
  const products = Object.entries(rules.strategy?.products ?? {}).filter(
    ([, d]) => d.tech >= 0 && d.group !== 'civilian',
  )
  const last = new Map<number, { inputs: ReturnType<typeof dependencies>; options: Options }>()
  return (player: number, own: DeepReadonly<House>, grid: Network) => {
    const inputs = dependencies(own, grid)
    const prior = last.get(player)
    if (
      prior &&
      prior.inputs.length === inputs.length &&
      inputs.every((item, i) => item === prior.inputs[i])
    )
      return prior.options
    const options: Options = { available: [], prices: {}, locked: {} }
    for (const [id, d] of products) {
      const reason = requirements(rules, own, grid, id)
      if (!reason) {
        options.available.push(id)
        options.prices[id] = price(rules, grid, id, bonusPricing)
      } else if (
        reason === 'BUILD_LIMIT' ||
        reason === 'NO_PAD' ||
        !d.faction ||
        d.faction === own.faction
      )
        options.locked[id] = reason
    }
    last.set(player, { inputs, options })
    return options
  }
}
