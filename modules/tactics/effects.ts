import { updateFear } from './infantry.js'
import { demolishBridge } from './bridges.js'
import { grab, airborne } from './displacement.js'
import { applyRadiation, radiationSite, needsRadiation } from './radiation.js'
import { Occupation } from './occupation.js'
import { routeKey } from './layers.js'
import { infantryOffset } from './walking.js'
import {
  same,
  terrainSpeed,
  allied,
  CELL,
  distanceSquared,
  interruptOrders,
  position,
  stop,
} from './model.js'
import type { Actor, GameWorld, Point, Shell } from './model.js'
import { earnExperience, experienceLevel } from './veterancy.js'
import {
  surface,
  building,
  center,
  restoreParasite,
  house,
  nearActor,
  service,
  facilities,
  spec,
  tagged,
} from './base.js'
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
    (cfg.timing
      ? !source?.parts.service?.flight?.disc?.arrived ||
        source.parts.service.flight.disc.target !== victim.id ||
        s.shieldUntil > w.tick
      : w.tick >= link.until) ||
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
  if (cfg.timing) link.until = w.tick + 2
  const h = house(w, victim.owner)
  if (spec(w, victim).power > 0) h.blackout = Math.max(h.blackout, w.tick + 2)
  else if (tagged(w.rules, victim.type, cfg.timing ? 'resource-destination' : 'refinery')) {
    // The house debit is on global frame multiples (0x6fa167). A link
    // established on such a frame participates in that same transfer.
    if (cfg.timing && w.tick % cfg.drainDelay !== 0) return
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
// The original creates a persistent connection (0x70fd70), without
// restarting the weapon, rolling reload jitter or reporting laser fire.
export function connectDisc(w: GameWorld, source: Actor, victim: Actor, weapon: string) {
  const s = service(victim)
  if (s.siphon || !victim.owner || s.shieldUntil > w.tick || !tagged(w.rules, victim.type, 'drainable'))
    return
  s.siphon = { source: source.id, weapon, next: w.tick, until: w.tick + 2 }
  siphon(w, victim)
}
export const grappleDelay = 71
export const grappleArm = 2
function infest(w: GameWorld, source: Actor, victim: Actor, damage: number, weapon: string) {
  const s = service(victim)
  if (s.infected || building(spec(w, victim)) || tagged(w.rules, victim.type, 'parasite-immune')) return
  const native = !!w.rules.strategy!.timing
  const grapple = w.rules.strategy!.weapons[weapon]!.effect === 'squid'
  const cycle = grapple ? 40 : w.rules.weapons[weapon]!.rof
  // Drone entry follows its jump projectile. A squid is attached at
  // once, with a longer initial grab animation and its own squeeze timer.
  s.infected = {
    owner: source.owner,
    type: source.type,
    hp: source.parts.health.hp,
    xp: service(source).xp,

    next:
      w.tick +
      (native ? (grapple ? grappleDelay : w.rules.strategy!.weapons[weapon]!.guidance ? 1 : 8) : 30),
    ...(native ? { interval: cycle, readyAt: source.parts.weapon.readyAt } : {}),
    ...(w.rules.strategy!.weapons[weapon]!.culling ? { culling: true } : {}),
    attack: native ? w.rules.weapons[weapon]!.damage : damage,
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
  const squid = restoreParasite(w, host, p, true)
  if (!squid && !house(w, p.owner).eliminated) return
  s.infected = null
  if (squid) squid.parts.weapon.readyAt = Math.max(squid.parts.weapon.readyAt, w.tick + 90)
}
// Return true for a replacement effect. Additive effects continue through
// the standard armor, distance and promotion damage calculation.
// Keep the original entity and its reload timer. The starting tile
// stays reserved in case another unit occupies the landing cell first.
function landJump(w: GameWorld, source: Actor, victim: Actor) {
  if (!w.rules.strategy?.timing || !w.get(source.id) || w.get(victim.id)) return
  const at = { ...position(victim) }
  const occupation = new Occupation(w)
  if (
    !terrainSpeed(surface(w), w.rules.units[source.type]!.movement, at) ||
    occupation.obstacles(source).has(routeKey(w.rules.map.width, w.rules.map.height, at))
  )
    return
  const s = service(source)
  stop(source)
  delete s.halt
  delete s.driveCarry
  if (spec(w, source).group === 'infantry') {
    const prior = service(victim)
    const slot = prior.walk?.slot ?? prior.subcell
    s.walk = {
      ...(prior.walk ? { x: prior.walk.x, y: prior.walk.y } : infantryOffset(slot)),
      slot,
      wait: true,
    }
  }
  occupation.move(source, at)
  w.emit('unit:moved', { entity: source.id, unit: source.type, owner: source.owner, ...at })
  for (const [zone, cell] of Object.entries(w.rules.map.zones))
    if (same(cell, at))
      w.emit('zone:entered', { zone, entity: source.id, unit: source.type, owner: source.owner, ...at })
}

export function warhead(w: GameWorld, shot: Shell, victim: Actor, base: number) {
  const meta = w.rules.strategy!.weapons[shot.weapon]!,
    def = w.rules.weapons[shot.weapon]!
  if (meta.radiationWarhead && tagged(w.rules, victim.type, 'radproof')) return true
  if (meta.effect === 'damage') return false
  const s = service(victim)
  if (s.shieldUntil > w.tick) return true
  const source = w.get(shot.source)
  const direct = shot.target === victim.id
  switch (meta.effect) {
    case 'pulse':
      return victim.id === shot.source || tagged(w.rules, victim.type, 'pulse-immune')
    case 'bite':
      if (spec(w, victim).group === 'infantry') {
        injure(w, victim, victim.parts.health.hp, shot.source, true, undefined, shot.weapon)
        if (source && direct) landJump(w, source, victim)
      }
      return true
    case 'tractor':
      if (source && direct) grab(w, source, victim, shot.weapon)
      return true
    case 'erase':
      // A Chronosphere transfer owns its freeze until the animation ends.
      if (s.frozenUntil > w.tick && !s.erasers) return true
      if (source && direct) {
        if (!s.erasers) {
          s.erasers = []
          // TemporalClass initialises from the type's full strength,
          // even for an already damaged target (0x71afa9..0x71afb9).
          s.erase = 10 * w.rules.units[victim.type]!.hp
        }
        if (!s.erasers.some((link) => link.source === source.id && link.seat === shot.seat))
          s.erasers.push({
            source: source.id,
            weapon: shot.weapon,
            ...(shot.seat !== undefined ? { seat: shot.seat } : {}),
          })
        s.frozenUntil = w.tick + 2
        stop(victim)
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
      if (spec(w, victim).group === 'infantry') {
        injure(w, victim, victim.parts.health.hp, shot.source, true, undefined, shot.weapon)
        if (source && direct) landJump(w, source, victim)
      } else if (source && direct) infest(w, source, victim, base, shot.weapon)
      return true
    case 'squid':
      if (source && direct && spec(w, victim).group === 'naval')
        infest(w, source, victim, base, shot.weapon)
      return true
    case 'bomb':
      if (direct && !s.bomb)
        s.bomb = {
          source: shot.source,
          // BombClass detonates when CurrentFrame is strictly past its deadline.
          due: w.tick + w.rules.strategy!.bombDelay + Number(!!w.rules.strategy!.timing),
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
    if (s.deployed) s.radiateAt = w.tick + (spec(w, e).deployFireDelay ?? 0)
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
// A beam is sustained while its shooter keeps the order. Removing the
// head transfers the remaining time to its helpers, losing the last one
// releases the victim immediately. Only one subtraction per logic frame.
export function temporal(w: GameWorld, victim: Actor, advance: boolean) {
  const state = service(victim),
    beams = state.erasers
  if (!beams) return
  let count = 0,
    work = 0
  for (const beam of beams) {
    const source = w.get(beam.source)
    if (!source) continue
    const s = service(source)
    if (beam.seat !== undefined) {
      if (s.passengers[beam.seat]?.gun?.lastTarget !== victim.id) continue
    } else if (source.parts.order.kind !== 'attack' || source.parts.order.target !== victim.id) continue
    if (s.frozenUntil > w.tick || s.disabledUntil > w.tick || s.lift || state.shieldUntil > w.tick)
      continue
    const gun = w.rules.weapons[beam.weapon]!
    const range = gun.range + (beam.seat === undefined ? 0 : w.rules.strategy!.openRange * CELL)
    if (distanceSquared(center(w.rules, source), nearActor(w, position(source), victim)) > range ** 2)
      continue
    beams[count++] = beam
    // The native linked list limits helper traversal (0x71ab10).
    if (count <= 52) work += gun.damage
  }
  beams.length = count
  if (!count) {
    delete state.erasers
    state.frozenUntil = state.erase = 0
    return
  }
  if (!advance) return
  state.frozenUntil = w.tick + 2
  state.erase -= work
  if (state.erase <= 0) {
    const first = beams[0]!
    injure(w, victim, victim.parts.health.hp, first.source, true, undefined, first.weapon)
  }
}

export function statuses(w: GameWorld, grids: Map<number, Network>) {
  const eco = w.globals.economy!
  eco.hazards = eco.hazards.filter((h) => h.until > w.tick)
  const actors = w.roster(),
    { profiles } = facilities(w)
  for (let i = 0; i < actors.length; i++) {
    const e = actors[i]!,
      profile = profiles[i]!
    if (!w.remains(actors, e)) continue
    const s = service(e)
    if (s.fear) updateFear(w, e)
    if (s.erasers) {
      temporal(w, e, true)
      if (!w.get(e.id)) continue
    }
    if (s.c4 && w.tick >= s.c4.due) {
      const { source, weapon, owner } = s.c4
      delete s.c4
      if (tagged(w.rules, e.type, 'repairhut')) demolishBridge(w, e, source)
      else injure(w, e, e.parts.health.hp, source, true, undefined, weapon, false, true, owner)
      if (!w.get(e.id)) continue
    }
    if (s.bomb && s.bomb.due <= w.tick && tagged(w.rules, e.type, 'repairhut')) {
      demolishBridge(w, e, s.bomb.source)
      s.bomb = null
      continue
    }
    if (!e.owner) continue
    if (profile.robot) {
      const net = grids.get(e.owner)!
      if (net.low || !net.providers.has('robot-control')) s.disabledUntil = w.tick + 1
    }
    if (s.deployed && w.tick >= (s.radiateAt ?? 0) && tagged(w.rules, e.type, 'desolator')) {
      const gun = spec(w, e).alternate,
        def = w.rules.weapons[gun],
        cfg = w.rules.strategy!
      const level = cfg.weapons[gun]?.radiation
      const p = position(e)
      if (level && def) {
        if (cfg.timing && !needsRadiation(w, p, level)) {
          // Deployed Desolators poll the unspent field on Guard, even
          // when the weapon finished reloading much earlier (0x5213e7).
          s.radiateAt =
            w.tick + (cfg.timing.guardMissionRate ?? 26) + 10 + w.random.below('radiation:poll', 11)
        } else {
          if (cfg.timing)
            w.globals.shots.push({
              source: e.id,
              owner: e.owner,
              weapon: gun,
              due: w.tick,
              air: false,
              ...p,
            })
          else radiationSite(w, p, gun, e.id)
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
          s.radiateAt =
            w.tick +
            (cfg.timing
              ? (cfg.weapons[gun]!.deployFrames ?? def.rof)
              : Math.max(def.rof, level * cfg.radiationScale - cfg.radiationStep))
        }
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
    if (
      parasite &&
      w.rules.strategy!.timing &&
      w.rules.strategy!.products[parasite.type]?.group === 'naval'
    ) {
      s.disabledUntil = Math.max(s.disabledUntil, w.tick + 1)
      e.parts.weapon.fireAt = null
    }
    if (parasite && w.tick >= parasite.next) {
      parasite.next = w.tick + (parasite.interval ?? 30)
      const cfg = w.rules.strategy!,
        victim = w.rules.units[e.type]!
      let cull = false
      // 0x629BB2 tests the host's condition BEFORE each squeeze.
      if (parasite.culling) {
        const elite = experienceLevel(w.rules, parasite.type, { ...parasite, xp: parasite.xp ?? 0 }) === 2
        const ratio = elite
          ? Math.max(cfg.conditionYellow ?? 50, cfg.conditionRed ?? 25)
          : (cfg.conditionRed ?? 25)
        cull = e.parts.health.hp * 100 <= victim.hp * ratio
      }
      injure(
        w,
        e,
        cull ? e.parts.health.hp : parasite.attack,
        parasite.source,
        true,
        undefined,
        undefined,
        false,
        false,
        parasite.owner,
        { cull },
      )
      if (!w.get(e.id)) {
        const unit = restoreParasite(w, e, parasite, cull)
        if (unit && e.owner && !allied(w.rules, parasite.owner, e.owner))
          earnExperience(w.rules, parasite.type, service(unit), victim.cost)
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
