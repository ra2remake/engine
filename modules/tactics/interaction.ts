import { allied } from './model.js'
import { building } from './foundation.js'
import type { ReadRules, Point } from './model.js'

// The service area is fixed by the layout. Neither damage nor the current
// state of a repair hut is part of this query.
export function nearestBridge(rules: ReadRules, at: Point) {
  const { width, match } = rules.map
  const parts = match!.bridges
  // Measure hut reach in the original projected axes. Multiply both
  // sides by 2*sx²*sy² to keep section selection deterministic.
  const { x: sx, y: sy } = match!.bridgeScale ?? { x: 1, y: 1 }
  let group: number | undefined,
    distance = 2 * (9 * sx * sy) ** 2
  for (const key of Object.keys(parts).map(Number)) {
    const dx = at.x - (key % width),
      dy = at.y - Math.floor(key / width)
    const d = ((dx - dy) * sy) ** 2 + ((dx + dy) * sx) ** 2
    if (d > distance) continue
    distance = d
    group = parts[key]!.group
  }
  return group
}

export function passengerWeapon(rules: ReadRules, type: string, aboard: string, elite = false) {
  const products = rules.strategy!.products
  const vehicle = products[type]!,
    mode = products[aboard]!.passengerMode
  return (elite && vehicle.elitePassengerWeapons[mode]) || vehicle.passengerWeapons[mode]
}

// The cursor and the simulation agree on the physical class a beam can lift.
// Visibility, firing arcs and an existing lock are checked at firing time.
export function tractorTarget(rules: ReadRules, type: string) {
  const group = rules.strategy!.products[type]!.group
  const unit = rules.units[type]!
  return (
    (group === 'vehicle' || group === 'naval') &&
    unit.movement !== 'air' &&
    !unit.tags.includes('organic')
  )
}

// The view can estimate possible interactions without the target's hidden
// state. Only the simulation can authorize an order and commit the arrival.
interface Contact {
  id: number
  type: string
  owner: number
  hp: number
  passengers: number
  used?: number | undefined
  firstPassenger?: string | undefined
  elite?: boolean
  controlled?: boolean | undefined
  links?: number | undefined
  lifted?: boolean | undefined
  bomb?: boolean | undefined
}
export function entryAction(rules: ReadRules, e: Contact, b: Contact) {
  const products = rules.strategy!.products
  const tagged = (type: string, tag: string) => rules.units[type]!.tags.includes(tag)
  const d = products[b.type]!,
    group = products[e.type]!.group,
    ally = e.owner === b.owner,
    friend = allied(rules, e.owner, b.owner)
  if (
    e.lifted ||
    b.lifted ||
    !rules.units[e.type]!.speed ||
    e.id === b.id ||
    e.controlled ||
    e.links ||
    b.controlled
  )
    return null
  const engineer = tagged(e.type, 'engineer')
  const infantry = group === 'infantry'
  if (
    b.bomb &&
    (friend || tagged(b.type, 'repairhut')) &&
    (engineer ||
      (products[e.type]!.passengerWeapons.length &&
        e.firstPassenger &&
        tagged(e.firstPassenger, 'engineer')))
  )
    return 'defuse'
  const aboard = e.firstPassenger
  if (
    friend &&
    products[e.type]!.passengerWeapons.length &&
    aboard &&
    tagged(aboard, 'engineer') &&
    rules.strategy!.weapons[passengerWeapon(rules, e.type, aboard, e.elite) ?? '']?.effect ===
      'drone-repair' &&
    (d.group === 'vehicle' || d.group === 'naval') &&
    rules.units[b.type]!.movement !== 'air' &&
    !tagged(b.type, 'submerged') &&
    b.hp < rules.units[b.type]!.hp
  )
    return 'repair-vehicle'
  if (building(d)) {
    if (engineer && tagged(b.type, 'repairhut')) return 'bridge'
    const damaged = b.hp < rules.units[b.type]!.hp
    if (engineer && damaged && ((friend && d.repairable) || (!b.owner && tagged(b.type, 'garrison'))))
      return 'repair'
    if (engineer && !friend && d.capturable)
      return b.owner && rules.map.match?.multiEngineer && b.hp * 5 > rules.units[b.type]!.hp * 2
        ? 'sabotage'
        : 'capture'
    if (!friend && b.owner && tagged(e.type, 'spy') && tagged(b.type, 'spyable')) return 'spy'
    if (ally && tagged(b.type, 'grinder') && group !== 'aircraft') return 'grind'
    if (
      ally &&
      ((tagged(b.type, 'depot') && group === 'vehicle') ||
        (d.producers.includes('naval') && group === 'naval')) &&
      rules.units[e.type]!.movement !== 'air' &&
      (e.bomb || e.hp < rules.units[e.type]!.hp)
    )
      return 'service'
    if (ally && d.producers.includes('aircraft') && group === 'aircraft') return 'rearm'
    if (
      friend &&
      tagged(b.type, 'refinery') &&
      !d.worker &&
      tagged(e.type, 'miner') &&
      !tagged(e.type, 'worker') &&
      !products[e.type]!.worker
    )
      return 'return'
  }
  if (!d.occupants || e.passengers) return null
  const used = b.used ?? b.passengers
  if (tagged(b.type, 'tankbunker')) {
    if (b.passengers || products[e.type]!.size > d.loadLimit) return null
  } else if (used + products[e.type]!.size > d.occupants || products[e.type]!.size > d.loadLimit)
    return null
  if (
    ((tagged(b.type, 'garrison') && (ally || b.owner === 0)) ||
      (ally && building(d) && tagged(b.type, 'open') && !tagged(b.type, 'tankbunker'))) &&
    infantry &&
    tagged(e.type, 'occupy') &&
    b.hp * 3 > rules.units[b.type]!.hp
  )
    return 'load'
  if (ally && infantry && tagged(b.type, 'bio')) return 'load'
  if (ally && group === 'vehicle' && tagged(b.type, 'tankbunker')) return 'load'
  if (
    ally &&
    tagged(b.type, 'transport') &&
    (infantry || (group === 'vehicle' && tagged(b.type, 'heavytransport')))
  )
    return 'load'
  return null
}
