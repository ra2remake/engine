import { orderPacks, validatePack, splitLayers } from '../packages/content/index.js'
import type { Pack } from '../packages/content/index.js'
import { check, canonical } from '../packages/contracts/data.js'

export interface Plan {
  order: string[]
  enabled: string[]
}
export interface ModPolicy {
  unavailable?: Record<string, string[]>
  editions?: readonly Pack[]
  defaults?: readonly string[]
  anchor?: Pack
  mapId?: string
  finalLayers?: readonly string[]
}
export type Catalog = ReadonlyMap<string, Pack> & { readonly policy: ModPolicy }
const isEdition = (list: Catalog, id: string) => list.policy.editions?.some((p) => p.id === id) ?? false
export function readAddons(files: readonly string[]): Pack[] {
  return files.flatMap((text) => {
    const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
    canonical(value)
    const items: Pack[] = Array.isArray(value) ? value : [value as Pack]
    for (const pack of items) validatePack(pack)
    return items
  })
}

export function catalog(extra: readonly Pack[], policy: ModPolicy = {}) {
  const { editions = [], mapId, finalLayers = [] } = policy
  const list = new Map<string, Pack>()
  for (const p of [...editions, ...extra]) {
    validatePack(p)
    check(p.id !== mapId && !finalLayers.includes(p.id) && !p.id.endsWith(':view'), 'RESERVED_ID ' + p.id)
    check(!list.has(p.id), 'DUPLICATE_ID ' + p.id)
    list.set(p.id, p)
  }
  return Object.assign(list, { policy })
}
// Only hard prerequisites affect availability. Ordering hints are optional.
export function dependencyIssues(list: Catalog) {
  const bad = new Map<string, string[]>()
  const visiting = new Set<string>(),
    done = new Set<string>()
  function visit(id: string): boolean {
    if (done.has(id)) return !bad.has(id)
    if (visiting.has(id)) return false
    visiting.add(id)
    const reasons = [...(list.policy.unavailable?.[id] ?? [])]
    for (const [dep, version] of Object.entries(list.get(id)?.requires ?? {})) {
      if (dep === list.policy.mapId && list.policy.anchor) {
        if (version !== '1.0.0' || !visit(list.policy.anchor.id)) reasons.push(dep + '@' + version)
        continue
      }
      if (list.get(dep)?.version !== version || !visit(dep)) reasons.push(dep + '@' + version)
    }
    visiting.delete(id)
    done.add(id)
    if (reasons.length) bad.set(id, reasons)
    return !reasons.length
  }
  for (const id of list.keys()) visit(id)
  return bad
}
function checked(list: Catalog, plan: Plan) {
  check(
    plan.order.length === list.size &&
      new Set(plan.order).size === list.size &&
      plan.order.every((id) => list.has(id)),
    'INVALID_MOD_ORDER',
  )
  check(
    new Set(plan.enabled).size === plan.enabled.length && plan.enabled.every((id) => list.has(id)),
    'UNKNOWN_MOD',
  )
  const blocked = dependencyIssues(list)
  for (const id of plan.enabled)
    check(!blocked.has(id), 'DEPENDENCY_MISSING ' + id + ' -> ' + blocked.get(id)?.join(', '))
  const active = new Set(plan.enabled)
  const items = plan.order.filter((id) => active.has(id)).map((id) => list.get(id)!)
  // The current map is generated from the active edition at launch.
  const last = items.findLastIndex((p) => isEdition(list, p.id))
  const { mapId, anchor: roster } = list.policy
  if (mapId && roster && active.has(roster.id))
    items.splice(last + 1, 0, { id: mapId, version: '1.0.0', requires: { [roster.id]: roster.version } })
  orderPacks(items, true)
  return { order: plan.order.slice(), enabled: plan.order.filter((id) => active.has(id)) }
}
export function defaultPlan(list: Catalog, previous?: Plan): Plan {
  const order = previous?.order.filter((id) => list.has(id)) ?? []
  // Place newly discovered prerequisites ahead of their consumers without
  // reordering previously arranged entries or an explicitly recorded plan.
  const existing = new Set(order)
  const placed = new Set<string>()
  const sorted: string[] = []
  function insert(id: string) {
    if (placed.has(id)) return
    placed.add(id)
    const item = list.get(id)!
    for (const dep of [...Object.keys(item.requires ?? {}), ...(item.loadAfter ?? [])]) {
      if (list.has(dep) && !existing.has(dep)) insert(dep)
    }
    sorted.push(id)
  }
  for (const id of order) insert(id)
  for (const id of list.keys()) insert(id)
  const enabled = previous
    ? previous.enabled.filter((id) => list.has(id))
    : [...(list.policy.defaults ?? [])]
  const blocked = dependencyIssues(list)
  return checked(list, { order: sorted, enabled: enabled.filter((id) => !blocked.has(id)) })
}
export function moveMod(list: Catalog, plan: Plan, id: string, step: 1 | -1) {
  const order = plan.order.slice()
  const at = order.indexOf(id)
  check(at >= 0 && at + step >= 0 && at + step < order.length, 'MOVE_OUTSIDE_LIST')
  const neighbor = list.get(order[at + step]!)!,
    item = list.get(id)!
  const later = step === 1 ? neighbor : item,
    earlier = step === 1 ? item : neighbor
  // The implicit map is inserted immediately after the active edition.
  // A mod asking for the current map must also stay below the edition.
  const { mapId } = list.policy
  const after = new Set([...Object.keys(later.requires ?? {}), ...(later.loadAfter ?? [])])
  check(
    !after.has(earlier.id) && !(mapId && after.has(mapId) && isEdition(list, earlier.id)),
    'DEPENDENCY_ORDER ' + later.id + ' -> ' + (after.has(earlier.id) ? earlier.id : mapId),
  )
  order.splice(at, 1)
  order.splice(at + step, 0, id)
  return checked(list, { order, enabled: plan.enabled })
}
export function toggleMod(list: Catalog, plan: Plan, id: string, on: boolean) {
  check(list.has(id), 'UNKNOWN_MOD ' + id)
  const active = new Set(plan.enabled)
  const { mapId, anchor: roster } = list.policy
  const deps = (p: Pack) =>
    Object.keys(p.requires ?? {}).map((d) => (d === mapId && roster ? roster.id : d))
  function enable(key: string, via: string) {
    if (active.has(key)) return
    const p = list.get(key)
    check(p, 'DEPENDENCY_MISSING ' + via + ' -> ' + key)
    active.add(key)
    for (const d of deps(p)) enable(d, key)
  }
  function disable(key: string) {
    if (!active.delete(key)) return
    for (const p of list.values()) if (active.has(p.id) && deps(p).includes(key)) disable(p.id)
  }
  if (on) enable(id, id)
  else disable(id)
  return checked(list, { order: plan.order, enabled: [...active] })
}
export function assemble(list: Catalog, plan: Plan, local: readonly Pack[]) {
  const ids = checked(list, plan).enabled
  const { anchor: roster, mapId, finalLayers = [] } = list.policy
  check(!roster || ids.includes(roster.id), 'MISSING_EDITION')
  const groups = new Map<string, Pack[]>()
  for (const pack of local) {
    const id = pack.viewOnly && pack.id.endsWith(':view') ? pack.id.slice(0, -5) : pack.id
    const components = groups.get(id) ?? []
    components.push(...splitLayers(pack))
    groups.set(id, components)
  }
  const last = ids.findLastIndex((id) => isEdition(list, id))
  const result: Pack[] = []
  ids.forEach((id, i) => {
    if (isEdition(list, id)) {
      const data = groups.get(id)
      check(data, 'MISSING_EDITION ' + id)
      result.push(...data)
    } else result.push(...splitLayers(list.get(id)!))
    if (mapId && i === last) result.push(...(groups.get(mapId) ?? []))
  })
  for (const id of finalLayers) result.push(...(groups.get(id) ?? []))
  return orderPacks(result, true)
}
