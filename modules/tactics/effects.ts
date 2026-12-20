import { demolishBridge } from './bridges.js'
import { grab, airborne } from './displacement.js'
import { applyRadiation, radiationSite } from './radiation.js'
import { CELL, distanceSquared, interruptOrders, position, stop } from './model.js'
import type { Actor, GameWorld, Point, Shell } from './model.js'
import { building, center, emitUnit, findExit, house, nearActor, service, spec, tagged } from './base.js'
import { detach, effect, injure } from './combat.js'
import type { Network } from './base.js'

export function blast(w: GameWorld, at: Point, radius: number, amount: number, source: number) {
  effect(w, 'weapon:impact', { ...at, source, weapon: 'area' })
  for (const e of w.entities()) {
    if (airborne(w, e)) continue
    const distance = distanceSquared(at, nearActor(w, at, e))
    if (distance > (radius * CELL) ** 2) continue
    const falloff = Math.min(radius * CELL, Math.floor(Math.sqrt(distance)))
    const damage = Math.floor((amount * (2 * radius * CELL - falloff)) / (2 * radius * CELL))
    injure(w, e, damage, source)
  }
}
// Keep the economy timer separate from the disc's attack cooldown.
function siphon(w: GameWorld, victim: Actor) {
  const s = service(victim),
    link = s.siphon
  if (!link) return
  const source = w.get(link.source)
  const cfg = w.rules.strategy!,
    gun = w.rules.weapons[link.weapon]
  const order = source?.parts.order
  if (
    !gun ||
    w.tick >= link.until ||
    !source ||
    !victim.owner ||
    source.owner === victim.owner ||
    order?.kind !== 'attack' ||
    order.target !== victim.id ||
    distanceSquared(position(source), nearActor(w, position(source), victim)) > gun.range ** 2
  ) {
    delete s.siphon
    return
  }
  const h = house(w, victim.owner)
  if (spec(w, victim).power > 0) h.blackout = Math.max(h.blackout, w.tick + 2)
  else if (tagged(w.rules, victim.type, 'refinery')) {
    if (w.tick < link.next) return
    const amount = Math.min(cfg.drainAmount, h.credits)
    h.credits -= amount
    house(w, source.owner).credits += amount
    link.next = w.tick + cfg.drainDelay
  } else {
    s.disabledUntil = Math.max(s.disabledUntil, w.tick + 2)
    victim.parts.weapon.fireAt = null
  }
}
function infest(w: GameWorld, source: Actor, victim: Actor, damage: number) {
  const s = service(victim)
  if (s.infected || building(spec(w, victim))) return
  s.infected = {
    owner: source.owner,
    type: source.type,
    hp: source.parts.health.hp,
    xp: service(source).xp,
    next: w.tick + 30,
    attack: damage,
    source: source.id,
  }
  detach(w, source)
  w.remove(source.id)
  effect(
    w,
    'unit:infested',
    { owner: victim.owner, entity: victim.id, ...position(victim) },
    source.owner,
  )
}
// A sonic pulse forces the squid back into the water. Keep its pilot
// and health, and give the freed ship a chance to move before another grab.
export function freeGrapple(w: GameWorld, host: Actor) {
  const s = service(host),
    p = s.infected
  if (!p || w.rules.strategy!.products[p.type]?.group !== 'naval') return
  const exit = findExit(w, position(host), p.type)
  if (!exit) return
  s.infected = null
  if (house(w, p.owner).eliminated) return
  const squid = emitUnit(w, p.owner, p.type, exit)
  squid.parts.health.hp = p.hp ?? squid.parts.health.hp
  service(squid).xp = p.xp ?? 0
  squid.parts.weapon.readyAt = w.tick + 90
}
// Return true for a replacement effect. Additive effects continue through
// the standard armor, distance and promotion damage calculation.
export function warhead(w: GameWorld, shot: Shell, victim: Actor, base: number) {
  const meta = w.rules.strategy!.weapons[shot.weapon]!,
    def = w.rules.weapons[shot.weapon]!
  if (meta.effect === 'damage') return false
  const s = service(victim)
  if (s.shieldUntil > w.tick) return true
  const source = w.get(shot.source)
  const direct = shot.target === victim.id
  switch (meta.effect) {
    case 'pulse':
      return victim.id === shot.source || tagged(w.rules, victim.type, 'pulse-immune')
    case 'bite':
      if (spec(w, victim).group === 'infantry')
        injure(w, victim, victim.parts.health.hp, shot.source, true, undefined, shot.weapon)
      return true
    case 'tractor':
      if (source && direct) grab(w, source, victim, shot.weapon)
      return true
    case 'erase':
      if (direct) {
        s.frozenUntil = w.tick + def.rof + 2
        s.erase += def.damage * def.rof
        stop(victim)
        if (s.erase >= Math.max(1, w.rules.units[victim.type]!.cost))
          injure(w, victim, victim.parts.health.hp, shot.source, true, undefined, shot.weapon)
      }
      return true
    case 'drain':
      if (source && victim.owner && direct) {
        const prior = s.siphon
        s.siphon = {
          source: source.id,
          weapon: shot.weapon,
          until: w.tick + def.rof + 2,
          next: prior?.source === source.id ? prior.next : w.tick,
        }
        siphon(w, victim)
      }
      return true
    case 'infest':
      if (spec(w, victim).group === 'infantry')
        injure(w, victim, victim.parts.health.hp, shot.source, true, undefined, shot.weapon)
      else if (source && direct) infest(w, source, victim, base)
      return true
    case 'squid':
      if (source && direct && spec(w, victim).group === 'naval') infest(w, source, victim, base)
      return true
    case 'bomb':
      if (direct && !s.bomb)
        s.bomb = {
          source: shot.source,
          due: w.tick + w.rules.strategy!.bombDelay,
          ...(meta.detonation ? { weapon: meta.detonation, owner: shot.owner } : {}),
        }
      return true
    case 'chaos':
      if (
        !building(spec(w, victim)) &&
        victim.id !== shot.source &&
        !tagged(w.rules, victim.type, 'psi-immune')
      ) {
        interruptOrders(victim)
        s.chaosUntil = w.tick + Math.max(45, base)
      }
      return true
    case 'airstrike':
      // Legacy units without a strike team still fire an ordinary shot.
      return false
    case 'virus':
      if (base >= victim.parts.health.hp)
        w.globals.economy!.hazards.push({
          at: { ...position(victim) },
          until: w.tick + 90,
          range: 2,
          damage: 7,
          source: shot.source,
        })
      return false
    default:
      return false
  }
}

export function areaAbility(w: GameWorld, e: Actor) {
  const s = service(e),
    gun = spec(w, e).alternate
  if (!gun) return false
  const kind = w.rules.strategy!.weapons[gun]!.effect,
    def = w.rules.weapons[gun]!
  if (kind !== 'pulse' && kind !== 'radiation') return false
  const p = position(e)
  stop(e)
  s.mission = null
  if (kind === 'pulse') {
    effect(w, 'weapon:fired', {
      entity: e.id,
      unit: e.type,
      owner: e.owner,
      weapon: gun,
      ...p,
      aimX: p.x,
      aimY: p.y,
      due: w.tick,
    })
    w.globals.shots.push({ source: e.id, owner: e.owner, weapon: gun, due: w.tick, air: false, ...p })
    s.cooldown = w.tick + def.rof
  } else {
    s.deployed = !s.deployed
    if (s.deployed) s.radiateAt = w.tick
    else delete s.radiateAt
  }
  return true
}
export function support(w: GameWorld, e: Actor, currentGrid: (owner: number) => Network) {
  if (!tagged(w.rules, e.type, 'prism') || currentGrid(e.owner).low) return 0
  let count = 0
  const cfg = w.rules.strategy!
  for (const a of w.entities()) {
    if (count >= cfg.prismMax) break
    if (a.id === e.id || a.owner !== e.owner || service(a).disabledUntil > w.tick) continue
    const support = spec(w, a).secondary
    if (
      distanceSquared(center(w.rules, e), position(a)) >
      (w.rules.weapons[support]?.range ?? 8 * CELL) ** 2
    )
      continue
    if (
      tagged(w.rules, a.type, 'prism') &&
      (service(a).buildUntil ?? 0) <= w.tick &&
      a.parts.weapon.readyAt <= w.tick &&
      a.parts.order.kind === 'idle'
    ) {
      a.parts.weapon.readyAt = w.tick + cfg.prismDelay
      if (support) {
        const target = center(w.rules, e)
        effect(w, 'weapon:fired', {
          entity: a.id,
          unit: a.type,
          owner: a.owner,
          weapon: support,
          ...center(w.rules, a),
          aimX: target.x,
          aimY: target.y,
          target: e.id,
          due: w.tick,
        })
      }
      count++
    }
  }
  return count
}
export function statuses(w: GameWorld, grids: Map<number, Network>) {
  const eco = w.globals.economy!
  eco.hazards = eco.hazards.filter((h) => h.until > w.tick)
  for (const e of w.entities()) {
    const s = service(e)
    if (s.bomb && s.bomb.due <= w.tick && tagged(w.rules, e.type, 'repairhut')) {
      demolishBridge(w, e, s.bomb.source)
      s.bomb = null
      continue
    }
    if (!e.owner) continue
    if (tagged(w.rules, e.type, 'robot')) {
      const net = grids.get(e.owner)!
      if (net.low || !net.providers.has('robot-control')) s.disabledUntil = w.tick + 1
    }
    if (tagged(w.rules, e.type, 'desolator') && s.deployed && w.tick >= (s.radiateAt ?? 0)) {
      const gun = spec(w, e).alternate,
        def = w.rules.weapons[gun],
        cfg = w.rules.strategy!
      const level = cfg.weapons[gun]?.radiation
      const p = position(e)
      if (level && def) {
        radiationSite(w, p, gun, e.id)
        effect(w, 'weapon:fired', {
          entity: e.id,
          unit: e.type,
          owner: e.owner,
          weapon: gun,
          ...p,
          aimX: p.x,
          aimY: p.y,
          due: w.tick,
        })
        s.radiateAt = w.tick + Math.max(def.rof, level * cfg.radiationScale - cfg.radiationStep)
      } else {
        eco.hazards.push({ at: { ...p }, range: 6, until: w.tick + 90, damage: 20, source: e.id })
        s.radiateAt = w.tick + 60
      }
    }
    if (s.siphon) siphon(w, e)
    if (s.frozenUntil <= w.tick) s.erase = 0
    else e.parts.weapon.fireAt = null
    if (s.bomb && s.bomb.due <= w.tick) {
      const { source, weapon, owner } = s.bomb
      s.bomb = null
      if (weapon && owner !== undefined)
        w.globals.shots.push({
          source,
          owner,
          weapon,
          ...position(e),
          target: e.id,
          intended: e.id,
          due: w.tick,
          air: false,
        })
      else blast(w, position(e), 1, w.rules.strategy!.bombDamage, source)
      if (!w.get(e.id)) continue
    }
    const parasite = s.infected
    if (parasite && w.tick >= parasite.next) {
      parasite.next = w.tick + 30
      injure(w, e, parasite.attack, parasite.source)
      if (!w.get(e.id) && !house(w, parasite.owner).eliminated) {
        const exit = findExit(w, position(e), parasite.type)
        if (exit) emitUnit(w, parasite.owner, parasite.type, exit)
      }
    }
  }
  applyRadiation(w)
  if (w.tick % 15 === 0)
    for (const hazard of eco.hazards) {
      if (hazard.radiation) continue
      for (const e of w.entities()) {
        const d = spec(w, e)
        if (building(d) || airborne(w, e) || tagged(w.rules, e.type, 'radproof')) continue
        if (distanceSquared(position(e), hazard.at) <= (hazard.range * CELL) ** 2)
          injure(
            w,
            e,
            d.group === 'infantry' ? hazard.damage : Math.max(1, Math.floor(hazard.damage / 6)),
            hazard.source,
          )
      }
    }
}
