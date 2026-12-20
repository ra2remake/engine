import { displaceGroup } from './displacement.js'
import type { Economy, StrikeTeam } from './strategy.js'
import type { Command } from '../../packages/contracts/protocol.js'
import {
  PARACHUTE_TICKS,
  type GameWorld,
  type Point,
  allied,
  CELL,
  distanceSquared,
  inside,
  interruptOrders,
  position,
  terrainSpeed,
} from './model.js'
import {
  tagged,
  center,
  building,
  emitUnit,
  findExit,
  gridFor,
  house,
  nearActor,
  service,
  spec,
} from './base.js'
import { detach, injure } from './combat.js'
import { owned, point } from './production.js'

export function launch(w: GameWorld, c: Command) {
  const e = owned(w, c),
    target = point(w, c)
  if (!e || !target) return 'INVALID_TARGET'
  const s = service(e),
    d = spec(w, e)
  if (!d.special || d.charge > s.charge || s.disabledUntil > w.tick) return 'NOT_READY'
  if (d.powered && gridFor(w, e.owner).low) return 'LOW_POWER'
  let origin = target
  if (d.special === 'teleport') {
    const { fromX: x, fromY: y } = c.payload
    if (typeof x !== 'number' || typeof y !== 'number' || !inside(w.rules.map, { x, y }))
      return 'BAD_ORIGIN'
    origin = { x, y }
    // A delayed group order can arrive after the selected vehicle moved,
    // died or boarded a transport. Do not spend the charge on an empty tile.
    if (c.payload.anchor !== undefined) {
      const anchor = typeof c.payload.anchor === 'number' && w.get(c.payload.anchor)
      if (
        !anchor ||
        anchor.owner !== e.owner ||
        spec(w, anchor).group !== 'vehicle' ||
        w.rules.units[anchor.type]!.movement === 'air' ||
        service(anchor).lift ||
        Math.max(Math.abs(position(anchor).x - x), Math.abs(position(anchor).y - y)) > d.range
      )
        return 'BAD_ORIGIN'
    }
  }
  const flight = d.special === 'airdrop' ? approach(w, target) : undefined
  const at =
    w.tick +
    {
      strike: w.rules.strategy!.nukeDelay,
      storm: w.rules.strategy!.stormDelay,
      shield: 0,
      force: 0,
      teleport: 0,
      scan: 0,
      mutate: 10,
      airdrop: Math.ceil(
        (Math.max(240, flight ? ((flight.steps + 4) * 80) / 3 : 240) * 100) /
          (w.rules.strategy!.airdropSpeedPercent ?? 100),
      ),
      control: 45,
    }[d.special]
  if (d.special === 'scan' && tagged(w.rules, e.type, 'recon-airfield')) {
    if (!sendPlane(w, e.owner, target, d.range)) return 'INVALID_TARGET'
    s.charge = 0
    w.emit('ability:launched', { owner: e.owner, ability: 'scan', at, amount: 0, ...target })
    w.emit('ability:activated', { owner: e.owner, ability: 'scan', ...target })
    return null
  }
  s.charge = 0
  delete s.announced
  if (d.special === 'force') {
    for (const other of w.entities())
      if (other.owner === e.owner && spec(w, other).special === 'force') service(other).charge = 0
  }
  if (d.special === 'strike')
    w.emit('ability:takeoff', {
      owner: e.owner,
      ability: d.special,
      amount: at - w.tick,
      ...center(w.rules, e),
    })
  w.globals.economy!.strikes.push({
    at,
    owner: e.owner,
    ability: d.special,
    ...(d.payload ? { payload: d.payload } : {}),
    target,
    source: e.id,
    origin,
    range: d.range,
    dropCount: d.dropCount,
  })
  w.emit('ability:launched', {
    owner: e.owner,
    ability: d.special,
    at,
    amount: at - w.tick,
    ...(flight ? { heading: flight.heading } : {}),
    ...target,
  })
  return null
}
function airdrop(w: GameWorld, owner: number, p: Point, amount: number) {
  const side = w.rules.strategy!.sides[house(w, owner).faction]!,
    type = side.drop
  for (let i = 0; i < (amount || side.dropCount); i++) {
    const at = findExit(w, p, type, { width: 1, height: 1 }, 5)
    if (at) {
      const trooper = service(emitUnit(w, owner, type, at))
      trooper.origin = 'airdrop'
      trooper.droppingUntil = trooper.disabledUntil = w.tick + PARACHUTE_TICKS
    }
  }
}
type Strike = Economy['strikes'][number]

// Use the normal combat phase for armor, distance, promotions, shields,
// bridge damage and radiation. The notification itself is public.
function detonate(w: GameWorld, strike: Strike, at: Point) {
  const { ability, source, owner, payload } = strike
  if (!payload || !(ability === 'strike' || ability === 'control' || ability === 'storm')) return
  w.globals.shots.push({
    x: at.x,
    y: at.y,
    owner,
    source,
    weapon: payload,
    due: w.tick,
    air: false,
    special: ability,
  })
  w.emit('ability:impact', { owner, ability, x: at.x, y: at.y, amount: 1 })
}

function weather(w: GameWorld, event: Strike) {
  const cfg = w.rules.strategy!,
    origin = event.target
  const elapsed = w.tick - event.at
  const clouds = (event.clouds ??= [])
  function spawn(p: Point) {
    clouds.push({ x: p.x, y: p.y, at: w.tick + cfg.stormWindup })
    w.emit('ability:cloud', {
      ability: event.ability,
      owner: event.owner,
      amount: cfg.stormWindup,
      x: p.x,
      y: p.y,
    })
  }
  if (elapsed < cfg.stormDuration) {
    if (elapsed % cfg.stormHit === 0) spawn(origin)
    const r = cfg.stormRadius
    if (r && elapsed % cfg.stormScatter === 0) {
      // Bounded, deterministic attempts. Dense cloud cover can suppress a
      // scattered hit, but never a scheduled hit at the selected target.
      for (let i = 0; i < 24; i++) {
        const x = origin.x + w.random.below('weather:x', r * 2 + 1) - r
        const y = origin.y + w.random.below('weather:y', r * 2 + 1) - r
        const place = { x, y }
        if (!inside(w.rules.map, place) || distanceSquared(origin, place) > (r * CELL) ** 2) continue
        if (clouds.some((c) => distanceSquared(place, c) < (cfg.stormSeparation * CELL) ** 2)) continue
        spawn(place)
        break
      }
    }
  }
  for (const cloud of clouds) if (cloud.at === w.tick) detonate(w, event, cloud)
  event.clouds = clouds.filter((c) => c.at + cfg.stormWindup > w.tick)
  return elapsed + 1 < cfg.stormDuration || event.clouds.some((c) => c.at > w.tick)
}
// A flight crosses the target on one of eight map axes. Stay on legal cells
// for collision/vision, extending the approach visually beyond that boundary.
function approach(w: GameWorld, target: Point) {
  const heading = w.random.below('flight:heading', 8)
  const dx = [0, 1, 1, 1, 0, -1, -1, -1][heading]!,
    dy = [-1, -1, 0, 1, 1, 1, 0, -1][heading]!
  function edge(sign: number) {
    let p = target,
      steps = 0
    while (true) {
      const q = { x: p.x + sign * dx, y: p.y + sign * dy }
      if (!terrainSpeed(w.rules, 'air', q)) return { p, steps }
      p = q
      steps++
    }
  }
  const { p: start, steps } = edge(-1)
  return { heading, start, steps, exit: edge(1).p }
}
function sendPlane(w: GameWorld, owner: number, target: Point, range: number) {
  const type = Object.keys(w.rules.units).find((k) => tagged(w.rules, k, 'recon-plane'))
  if (!type || !terrainSpeed(w.rules, 'air', target)) return false
  const { start, exit, steps, heading } = approach(w, target)
  const occupied = [...w.entities()].some(
    (e) => w.rules.units[e.type]!.movement === 'air' && distanceSquared(position(e), start) === 0,
  )
  const entrance = occupied ? findExit(w, start, type, { width: 1, height: 1 }, 3) : start
  if (!entrance) return false
  const plane = emitUnit(w, owner, type, entrance)
  service(plane).facing = heading
  service(plane).sortie = {
    approach: { heading, start: w.tick },
    target,
    exit,
    range,
    until:
      w.tick +
      Math.max(
        1800,
        Math.ceil(
          ((steps + Math.abs(exit.x - target.x) + Math.abs(exit.y - target.y) + 8) * CELL) /
            w.rules.units[type]!.speed,
        ) * 2,
      ),
  }
  plane.parts.order = { kind: 'move', destination: target }
  return true
}
// The squadron shares a seeded inbound heading. As with reconnaissance
// flights the simulation begins on legal boundary cells and the renderer
// extends the first 45 ticks beyond the playable edge.
export function strikeFlight(
  w: GameWorld,
  team: StrikeTeam,
  count: number,
  caller: number,
  owner: number,
  target: Point,
  victim: number,
) {
  const type = team.aircraft!
  const speed = w.rules.units[type]!.speed
  const { start, exit, steps, heading } = approach(w, target)
  const distance = steps * 2 + Math.abs(exit.x - target.x) + Math.abs(exit.y - target.y) + 12
  const until = w.tick + Math.ceil((distance * CELL * 2) / speed) + 45 + count * team.spacing
  const occupied = [...w.entities()].some(
    (e) => w.rules.units[e.type]!.movement === 'air' && distanceSquared(position(e), start) === 0,
  )
  for (let i = 0; i < count; i++) {
    const at = i === 0 && !occupied ? start : findExit(w, start, type, { width: 1, height: 1 }, 5)
    if (!at) break
    const plane = emitUnit(w, owner, type, at)
    const state = service(plane)
    state.facing = heading
    state.sortie = { caller, target, exit, range: 0, until, approach: { heading, start: w.tick } }
    plane.parts.weapon.readyAt = w.tick + 45 + i * team.spacing
    plane.parts.order = { kind: 'attack', target: victim }
  }
}

function overflights(w: GameWorld) {
  for (const e of w.entities()) {
    const flight = service(e).sortie
    if (!flight) continue
    const at = position(e)
    if (flight.until <= w.tick || (flight.returning && distanceSquared(at, flight.exit) <= CELL ** 2)) {
      w.remove(e.id)
      continue
    }
    if (flight.caller) {
      if (!flight.returning && (e.parts.order.kind !== 'attack' || !service(e).ammo))
        flight.returning = true
      if (flight.returning && e.parts.order.kind !== 'move')
        e.parts.order = { kind: 'move', destination: flight.exit }
      continue
    }
    if (!flight.returning && distanceSquared(at, flight.target) <= (2 * CELL) ** 2) {
      flight.returning = true
      w.globals.economy!.scans.push({
        owner: e.owner,
        target: flight.target,
        range: flight.range,
        until: w.tick + 180,
      })
      w.emit('ability:impact', { owner: e.owner, ability: 'scan', ...flight.target })
      e.parts.order = { kind: 'move', destination: flight.exit }
    }
  }
}
export function specials(w: GameWorld) {
  overflights(w)
  const economy = w.globals.economy!
  if (economy.flashes) {
    economy.flashes = economy.flashes.filter((f) => f.until > w.tick)
    if (!economy.flashes.length) delete economy.flashes
  }
  economy.scans = economy.scans.filter((scan) => scan.until > w.tick)
  let keep = 0
  for (const strike of economy.strikes) {
    if (strike.at > w.tick) {
      economy.strikes[keep++] = strike
      continue
    }
    const { ability, source, range, owner, target, origin } = strike
    if (strike.at === w.tick) w.emit('ability:activated', { owner, ability, ...target })
    if (strike.payload && ability === 'storm') {
      if (weather(w, strike)) economy.strikes[keep++] = strike
      continue
    }
    if (strike.payload && (ability === 'control' || ability === 'strike')) {
      detonate(w, strike, target)
      if (ability === 'strike') continue
    }
    if (ability === 'airdrop' || ability === 'scan') {
      if (ability === 'airdrop') airdrop(w, owner, target, strike.dropCount)
      else economy.scans.push({ owner, target, range, until: w.tick + 180 })
      w.emit('ability:impact', { owner, ability, ...target })
      continue
    }
    if (ability === 'teleport') {
      w.emit('ability:origin', { owner, ability, ...origin })
      displaceGroup(w, origin, target, range, source)
      w.emit('ability:impact', { owner, ability, ...target })
      continue
    }
    if (ability === 'force')
      house(w, owner).blackout = Math.max(
        house(w, owner).blackout,
        w.tick + w.rules.strategy!.forceBlackout,
      )
    for (const actor of w.entities()) {
      if (actor.parts.missile) continue
      const d = spec(w, actor),
        s = service(actor)
      const p0 = nearActor(w, origin, actor)
      const distance = distanceSquared(origin, p0)
      const square = ability === 'control' || ability === 'shield'
      if (
        square
          ? Math.max(Math.abs(p0.x - origin.x), Math.abs(p0.y - origin.y)) > range
          : distance > (range * CELL) ** 2
      )
        continue
      if (ability === 'force') {
        if (
          building(d) &&
          allied(w.rules, owner, actor.owner) &&
          s.shieldUntil < w.tick + w.rules.strategy!.forceDuration
        ) {
          s.shieldUntil = w.tick + w.rules.strategy!.forceDuration
          s.forceShield = true
        }
      } else if (ability === 'shield') {
        if (d.group === 'infantry') injure(w, actor, actor.parts.health.hp, source)
        else if (s.shieldUntil < w.tick + w.rules.strategy!.shieldDuration) {
          s.shieldUntil = w.tick + w.rules.strategy!.shieldDuration
          delete s.forceShield
        }
      } else if (ability === 'mutate') {
        if (d.group !== 'infantry' || s.shieldUntil > w.tick) continue
        w.emit('ability:mutation', { owner, ability, ...position(actor), amount: s.subcell ?? 0 })
        if (w.rules.units[actor.type]!.tags.includes('mutation-lethal')) {
          injure(w, actor, actor.parts.health.hp, source)
          continue
        }
        const type = Object.keys(w.rules.units).find((id) => w.rules.units[id]!.tags.includes('mutant'))
        const at = position(actor)
        detach(w, actor)
        w.remove(actor.id)
        if (type && terrainSpeed(w.rules, w.rules.units[type]!.movement, at)) emitUnit(w, owner, type, at)
      } else if (ability === 'control' && !building(d)) {
        if (
          allied(w.rules, owner, actor.owner) ||
          !actor.owner ||
          w.rules.units[actor.type]!.immune ||
          s.shieldUntil > w.tick
        )
          continue
        detach(w, actor)
        interruptOrders(actor)
        actor.owner = owner
        actor.parts.control.originalOwner = owner
      } else if (!strike.payload) {
        // Legacy MODs may define a super weapon without a payload.
        const strength = ability === 'storm' ? 750 : ability === 'control' ? 900 : 1200
        const multiplier = ability === 'storm' ? 65 + w.random.below('storm:damage', 71) : 100
        const damage = Math.floor(
          (strength * multiplier * (2 * range * CELL - Math.floor(Math.sqrt(distance)))) /
            (200 * range * CELL),
        )
        injure(w, actor, damage, source)
      }
    }
    if (!(ability === 'control' && strike.payload))
      w.emit('ability:impact', { owner, ability, ...target })
  }
  economy.strikes.length = keep
}
