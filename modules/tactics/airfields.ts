import type { Actor, GameWorld, Point, ReadActor } from './model.js'
import { position, same, stop, distanceSquared, terrainSpeed } from './model.js'
import { footprint, pointKey, service, spec, tagged } from './base.js'
import { blast } from './effects.js'
import { injure } from './combat.js'

// A berth is reserved for the whole sortie. Occupying its tile in the
// air for one tick does not transfer the reservation to the flying unit.
export function pads(w: GameWorld, base: ReadActor): Point[] {
  const d = spec(w, base),
    p = position(base)
  if (d.pads?.length) return d.pads.map((q) => ({ x: p.x + q.x, y: p.y + q.y }))
  return [...footprint(p, d)].slice(0, d.occupants || 4)
}

export function freePad(w: GameWorld, base: ReadActor, ignore = 0) {
  const cells = pads(w, base),
    reserved = new Set<number>(),
    busy = new Set<number>()
  for (const e of w.entities()) {
    if (e.id === ignore || w.rules.units[e.type]!.movement !== 'air') continue
    const s = service(e)
    if (s.factory === base.id && s.pad !== undefined && base.owner === e.owner) reserved.add(s.pad)
    busy.add(pointKey(w, position(e)))
  }
  const index = cells.findIndex(
    (p, i) => !reserved.has(i) && !busy.has(pointKey(w, p)) && terrainSpeed(w.rules, 'air', p),
  )
  return index >= 0 ? { index, at: cells[index]! } : undefined
}

export function allocatePads(w: GameWorld) {
  const eco = w.globals.economy!
  if (eco.crashes?.length) {
    const due = eco.crashes.filter((item) => item.due <= w.tick)
    eco.crashes = eco.crashes.filter((item) => item.due > w.tick)
    for (const item of due) blast(w, item.at, 1, item.damage, item.source)
  }
  const planes: Actor[] = []
  const fields = new Map<number, { base: Actor; cells: Point[]; taken: Set<number> }>()
  for (const e of w.entities()) {
    if (!e.owner) continue
    if (tagged(w.rules, e.type, 'airport-bound')) planes.push(e)
    else if (spec(w, e).producers.includes('aircraft'))
      fields.set(e.id, { base: e, cells: pads(w, e), taken: new Set() })
  }
  const pending: Actor[] = []
  for (const e of planes) {
    const s = service(e),
      field = fields.get(s.factory)
    if (
      field &&
      e.owner === field.base.owner &&
      s.pad !== undefined &&
      field.cells[s.pad] &&
      !field.taken.has(s.pad)
    ) {
      field.taken.add(s.pad)
    } else pending.push(e)
  }
  for (const e of pending) {
    const s = service(e)
    const preferred = s.factory
    s.factory = 0
    delete s.pad
    // A pilot on a sortie can still be redirected after the base is lost.
    // Do not reserve a different field until the last order finishes.
    if (
      s.mission?.kind !== 'rearm' &&
      (e.parts.order.kind !== 'idle' || s.mission || s.plan?.remaining.length)
    )
      continue
    let best = Infinity
    for (const [id, field] of fields) {
      if (field.base.owner !== e.owner) continue
      for (const [index, p] of field.cells.entries()) {
        if (field.taken.has(index)) continue
        const value = id === preferred ? 0 : distanceSquared(position(e), p)
        if (value >= best) continue
        best = value
        s.pad = index
        s.factory = id
      }
    }
    if (s.factory) fields.get(s.factory)!.taken.add(s.pad!)
  }
  for (const e of planes) {
    const s = service(e),
      order = e.parts.order
    const returning = s.mission?.kind === 'rearm'
    if (!returning && (order.kind !== 'idle' || s.mission || s.plan?.remaining.length)) {
      s.parked = false
      continue
    }
    const pad = fields.get(s.factory)?.cells[s.pad!]
    if (!pad) {
      // A failed automatic reload must not erase the rest of a flight plan.
      if (returning && s.plan?.remaining.length) {
        stop(e)
        s.mission = null
        s.parked = false
        continue
      }
      injure(w, e, e.parts.health.hp, e.id, true, undefined, undefined, false, true)
      continue
    }
    const landed = same(position(e), pad)
    if (landed && !s.parked) s.workAt = w.tick + spec(w, e).reload
    s.parked = landed
    if (!landed || s.ammo < spec(w, e).ammo) s.mission = { kind: 'rearm', target: s.factory }
    else if (returning) {
      s.mission = null
      stop(e)
    }
  }
}
