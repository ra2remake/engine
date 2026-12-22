import { airborne } from './displacement.js'
import { percentFloor } from './precision.js'
import { service, spec, surface } from './base.js'
import { position, stop, terrainSpeed, type Actor, type GameWorld, type ReadActor } from './model.js'
import { trained } from './veterancy.js'

// InfantryClass +0x6d4 is a decaying fear counter. +0x6db is the
// separate prone flag, set by Down and cleared by Up or Deploy.
// A second hit can prolong cover without restarting its animation.
export function frighten(w: GameWorld, victim: Actor, attacker: Actor | undefined) {
  if (!w.rules.strategy?.timing) return
  const type = spec(w, victim)
  if (
    type.group !== 'infantry' ||
    type.fearless ||
    trained(w.rules, victim, 'fearless') ||
    airborne(w, victim)
  )
    return
  const s = service(victim)
  const prior = Math.max(0, (s.fear?.until ?? 0) - w.tick)
  const hp = victim.parts.health.hp,
    max = w.rules.units[victim.type]!.hp
  // 0x518c45: without a live attacker, or above the first threshold,
  // only add the health-dependent increment.
  const { conditionRed = 25, conditionYellow = 50 } = w.rules.strategy!
  const fear =
    attacker && prior < 100
      ? type.fraidyCat
        ? 300
        : 100
      : Math.min(
          300,
          prior + (hp * 100 <= max * conditionRed ? 50 : hp * 100 <= max * conditionYellow ? 25 : 12),
        )
  const f = (s.fear ??= { until: 0 })
  f.until = w.tick + fear
  if (type.fraidyCat && attacker && fear >= 200) {
    const p = position(victim),
      q = position(attacker)
    f.away = { x: Math.sign(p.x - q.x), y: Math.sign(p.y - q.y) }
  }
}

export function prone(e: ReadActor) {
  return e.parts.service?.fear?.down !== undefined && !e.parts.service.deployed
}

export function pronePower(e: ReadActor, damage: number, percent = 100) {
  // 0x517fc1 reduces raw damage before distance falloff and Verses.
  return damage > 0 && percent !== 100 && prone(e) ? Math.max(1, percentFloor(damage, percent)) : damage
}

// 0x521d80 subtracts the integer third from the current stride.
export function crawlSpeed(speed: number) {
  return speed - Math.trunc(speed / 3)
}

function scatter(w: GameWorld, e: Actor) {
  const s = service(e),
    f = s.fear!,
    p = position(e),
    u = w.rules.units[e.type]!
  if (
    !u.speed ||
    s.deployed ||
    s.lift ||
    s.leap ||
    s.disabledUntil > w.tick ||
    s.frozenUntil > w.tick ||
    s.mission ||
    e.parts.order.kind !== 'idle' ||
    e.parts.motor.next ||
    airborne(w, e)
  )
    return
  const start = w.random.below('infantry:panic', 8)
  const away = f.away
  delete f.away
  for (let i = 0; i < 8; i++) {
    const dir = (start + i) % 8
    const dx = dir < 3 ? 1 : dir < 4 ? 0 : dir < 7 ? -1 : 0
    const dy = dir === 0 || dir >= 6 ? -1 : dir === 2 || dir === 3 || dir === 4 ? 1 : 0
    if (away && i < 6 && dx * away.x + dy * away.y <= 0) continue
    const destination = { x: p.x + dx, y: p.y + dy }
    if (!terrainSpeed(surface(w), u.movement, destination)) continue
    stop(e)
    s.blocked = 0
    e.parts.order = { kind: 'move', destination }
    return
  }
}

export function updateFear(w: GameWorld, e: Actor) {
  const s = service(e),
    f = s.fear!
  const fear = f.until - w.tick
  if (fear <= 0) {
    delete s.fear
    return
  }
  const d = spec(w, e)
  if (s.deployed || airborne(w, e)) {
    delete f.down
    delete f.up
    return
  }
  if (d.fraidyCat) {
    if (fear > 50) scatter(w, e)
    return
  }
  if (!d.crawls) return
  if (f.down !== undefined) {
    if (fear < 50) {
      delete f.down
      f.up = w.tick
    }
    return
  }
  // A moving human-controlled unit finishes its move standing unless
  // it was already down. Computer houses can drop in mid-stride.
  const moving = e.parts.motor.next || e.parts.order.kind === 'move'
  if (fear >= 50 && (!moving || !e.owner || w.rules.map.match?.computerPlayers?.includes(e.owner))) {
    delete f.up
    f.down = w.tick
  }
}
