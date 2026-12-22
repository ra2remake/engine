import type { DeepReadonly } from '../../packages/contracts/data.js'
import type { GameWorld, Point, ReadActor, ReadRules } from './model.js'
import type { DetectorState } from './strategy.js'
import { building, center, gridFor, tagged } from './base.js'
import { allied } from './model.js'

type Site = DetectorState['sites'][number]

// Westwood stores signed per-house counters on cells (0x4870D0, 0x4870F0).
// Record the contributing circles instead. A negative count must survive a
// save, even after the building that caused it has gone.
function stamp(rules: ReadRules, state: DetectorState, site: Site, delta: 1 | -1) {
  const { owner, x, y, type } = site,
    d = rules.strategy!.products[type]!
  function adjust(radius: number, disguise: boolean) {
    if (!radius) return
    const list = state.marks
    const i = list.findIndex(
      (m) =>
        m.owner === owner && m.x === x && m.y === y && m.radius === radius && m.disguise === disguise,
    )
    if (i === -1) list.push({ owner, x, y, radius, disguise, count: delta })
    else {
      list[i]!.count += delta
      if (!list[i]!.count) list.splice(i, 1)
    }
  }
  // 0x455820 adds SensorsSight, but 0x4556E1 subtracts
  // CloakRadiusInCells (default 20). Disguise counters use one radius.
  if (tagged(rules, type, 'sensor-array'))
    adjust(delta > 0 ? d.sensors : (d.cloakRadiusInCells ?? 20), false)
  if (tagged(rules, type, 'detect-disguise')) adjust(d.detectDisguiseRange ?? 0, true)
}

const equipped = new WeakMap<ReadRules, Set<string>>()
export function refreshSensors(w: GameWorld, initial = false) {
  const strategy = w.rules.strategy
  if (!strategy?.timing) return
  let types = equipped.get(w.rules)
  if (!types) {
    types = new Set(
      Object.keys(strategy.products).filter((type) => {
        const d = strategy.products[type]!
        return (
          building(d) &&
          (tagged(w.rules, type, 'sensor-array') ||
            (!!d.detectDisguiseRange && tagged(w.rules, type, 'detect-disguise')))
        )
      }),
    )
    equipped.set(w.rules, types)
  }
  if (!types.size) return
  const eco = w.globals.economy!
  let state = eco.detectors
  const drain = initial ? new Set<number>() : undefined
  let sites: Site[] | undefined
  for (const e of w.entities()) {
    if (!e.owner || e.parts.missile) continue
    const d = strategy.products[e.type]!
    if (types.has(e.type)) {
      const s = e.parts.service!
      if (!s.sale && (s.buildUntil ?? 0) <= w.tick && (!d.needsEngineer || s.commissioned)) {
        const { owner, id, type } = e,
          p = center(w.rules, e)
        state ??= { sites: [], marks: [] }
        const old = state.sites.find(
          (t) => t.id === id && t.owner === owner && t.type === type && t.x === p.x && t.y === p.y,
        )
        const site = old ?? { owner, id, type, ...p }
        ;(sites ??= []).push(site)
        // During map placement demand is accumulated in object order
        // before the first supply update. Power is tested only on add.
        if (!old && (!d.powered || d.power >= 0 || !(drain ? drain.has(owner) : gridFor(w, owner).low)))
          stamp(w.rules, state, site, 1)
      }
    }
    if (drain && d.power < 0) drain.add(e.owner)
  }
  if (!state) return
  for (const site of state.sites) if (!sites?.includes(site)) stamp(w.rules, state, site, -1)
  state.sites = sites ?? []
  if (state.sites.length || state.marks.length) eco.detectors = state
  else delete eco.detectors
}

function inside(p: Point, at: Point, radius: number) {
  return (p.x - at.x) ** 2 + (p.y - at.y) ** 2 < radius * radius
}

// The caller supplies nearby units. Building marks can outlive their
// source or extend beyond its sight so they cannot use the unit index.
export function sensorCount(
  rules: ReadRules,
  state: DeepReadonly<DetectorState> | undefined,
  owner: number,
  at: Point,
  units: Iterable<ReadActor>,
  disguise = false,
) {
  let count = 0
  if (state)
    for (const m of state.marks)
      if (m.owner === owner && m.disguise === disguise && inside(m, at, m.radius)) count += m.count
  // Mobile DetectDisguise is a personal ability. Mobile SensorsSight
  // contributes to shared sonar even without the Sensors flag (0x4DE888).
  if (!disguise)
    for (const e of units) {
      if (
        e.owner !== owner ||
        e.parts.missile ||
        e.parts.service?.mineRestUntil !== undefined ||
        e.parts.service?.lift
      )
        continue
      const d = rules.strategy!.products[e.type]!
      if (d.sensors && !building(d) && inside(center(rules, e), at, d.sensors)) count++
    }
  return count
}

export function sensorContact(
  rules: ReadRules,
  state: DeepReadonly<DetectorState> | undefined,
  owner: number,
  at: Point,
  units: readonly ReadActor[],
  disguise: boolean,
) {
  if (disguise && !state) return false
  // Counters are signed independently. A deficit at one base cannot
  // cancel an ally's live detector.
  return rules.map.players.some(
    (id) => allied(rules, owner, id) && sensorCount(rules, state, id, at, units, disguise) > 0,
  )
}
