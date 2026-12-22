import { chronoTransferTicks, specialLightTicks } from './strategy.js'
import { airborne, displaceGroup, freezeGroup } from './displacement.js'
import { flyby, sendStrike } from './flyby.js'
import { Occupation } from './occupation.js'
import type { Economy, StrikeTeam } from './strategy.js'
import type { Command } from '../../packages/contracts/protocol.js'
import {
  PARACHUTE_TICKS,
  type GameWorld,
  type Actor,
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
  surface,
  ring,
  center,
  building,
  emitUnit,
  findExit,
  gridFor,
  house,
  nearActor,
  withinForceShield,
  service,
  spec,
} from './base.js'
import { detach, injure } from './combat.js'
import { owned, point } from './production.js'

// A single superweapon type has one recharge timer per house. A radar
// and a psychic sensor both use the scan command but have distinct clocks.
export function chargeKey(w: GameWorld, e: Actor) {
  const d = spec(w, e)
  return d.abilityKey ?? (d.special === 'force' ? 'force' : e.type)
}
export function resetCharge(w: GameWorld, e: Actor) {
  const key = chargeKey(w, e)
  for (const other of w.entities()) {
    if (other.owner === e.owner && chargeKey(w, other) === key) {
      service(other).charge = 0
      delete service(other).announced
    }
  }
}

export function launch(w: GameWorld, c: Command) {
  const e = owned(w, c),
    target = point(w, c)
  if (!e || !target) return 'INVALID_TARGET'
  const s = service(e),
    d = spec(w, e)
  if (!d.special || d.charge > s.charge || s.disabledUntil > w.tick) return 'NOT_READY'
  if ((d.abilityPowered ?? d.powered) && gridFor(w, e.owner).low) return 'LOW_POWER'
  // Claim the weather controller before consuming a charge. Commands from
  // different houses may arrive on the same tick, before any clouds form.
  if (d.special === 'storm' && w.globals.economy!.strikes.some((s) => s.ability === 'storm'))
    return 'STORM_BUSY'
  if (d.special === 'control' && (w.globals.economy!.dominatorUntil ?? 0) > w.tick)
    return 'DOMINATOR_BUSY'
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
  const recon = d.special === 'scan' && tagged(w.rules, e.type, 'recon-airfield')
  const timing = w.rules.strategy!.timing
  if (timing?.flightLevel && timing.paradropRadius && (d.special === 'airdrop' || recon)) {
    const start = approach(w, target).start
    if (!flyby(w, e.owner, target, start, recon ? undefined : d.dropCount, d.dropType))
      return 'INVALID_TARGET'
    resetCharge(w, e)
    w.emit('ability:launched', { owner: e.owner, ability: d.special, at: w.tick, amount: 0, ...target })
    if (recon) w.emit('ability:activated', { owner: e.owner, ability: d.special, ...target })
    return null
  }
  const flight = d.special === 'airdrop' ? approach(w, target) : undefined
  const at =
    w.tick +
    {
      strike: w.rules.strategy!.nukeDelay,
      storm: w.rules.strategy!.stormDelay,
      shield: 0,
      force: 0,
      teleport: chronoTransferTicks,
      scan: 0,
      mutate: d.payload ? 0 : 10,
      airdrop: Math.ceil(
        (Math.max(240, flight ? ((flight.steps + 4) * 80) / 3 : 240) * 100) /
          (w.rules.strategy!.airdropSpeedPercent ?? 100),
      ),
      control: w.rules.strategy!.controlDelay ?? 45,
    }[d.special]
  if (d.special === 'scan' && tagged(w.rules, e.type, 'recon-airfield')) {
    if (!sendPlane(w, e.owner, target, d.range)) return 'INVALID_TARGET'
    resetCharge(w, e)
    w.emit('ability:launched', { owner: e.owner, ability: 'scan', at, amount: 0, ...target })
    w.emit('ability:activated', { owner: e.owner, ability: 'scan', ...target })
    return null
  }
  resetCharge(w, e)
  if (d.special === 'strike')
    w.emit('ability:takeoff', {
      owner: e.owner,
      ability: d.special,
      amount: at - w.tick,
      ...center(w.rules, e),
    })
  if (d.special === 'control') w.globals.economy!.dominatorUntil = w.tick + specialLightTicks(at - w.tick)
  const travelers = d.special === 'teleport' ? freezeGroup(w, origin, d.range, at + 1) : undefined
  w.globals.economy!.strikes.push({
    ...(travelers ? { travelers } : {}),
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
  if (travelers) {
    w.emit('ability:origin', { owner: e.owner, ability: d.special, ...origin })
    w.emit('ability:activated', { owner: e.owner, ability: d.special, ...target })
  }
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
  if (
    !payload ||
    !(ability === 'strike' || ability === 'control' || ability === 'storm' || ability === 'mutate')
  )
    return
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
  // The two timers run against the global frame counter. Deferring a
  // storm changes which cycle it enters (0x53A944), not the cycle itself.
  const clock = cfg.timing ? w.tick : elapsed
  const active = (age: number) => (cfg.timing ? age <= cfg.stormDuration : age < cfg.stormDuration)
  if (active(elapsed)) {
    if (clock % cfg.stormHit === 0) spawn(origin)
    const r = cfg.stormRadius
    if (r && clock % cfg.stormScatter === 0) {
      // Bounded, deterministic attempts. Dense cloud cover can suppress a
      // scattered hit, but never a scheduled hit at the selected target.
      // Each axis is sampled independently. The game tries three
      // locations and uses Manhattan separation against living clouds.
      for (let i = 0; i < (cfg.timing ? 3 : 24); i++) {
        const x = origin.x + w.random.below('weather:x', r * 2 + 1) - r
        const y = origin.y + w.random.below('weather:y', r * 2 + 1) - r
        const place = { x, y }
        if (!inside(w.rules.map, place)) continue
        if (cfg.timing) {
          if (clouds.some((c) => Math.abs(x - c.x) + Math.abs(y - c.y) < cfg.stormSeparation)) continue
        } else {
          if (distanceSquared(origin, place) > (r * CELL) ** 2) continue
          if (clouds.some((c) => distanceSquared(place, c) < (cfg.stormSeparation * CELL) ** 2)) continue
        }
        spawn(place)
        break
      }
    }
  }
  for (const cloud of clouds) if (cloud.at === w.tick) detonate(w, event, cloud)
  event.clouds = clouds.filter((c) => c.at + cfg.stormWindup > w.tick)
  return active(elapsed + 1) || event.clouds.some((c) => c.at > w.tick)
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
  if (w.rules.strategy!.timing?.flightLevel && w.rules.strategy!.products[type]?.flightTurnRate) {
    const spotter = w.get(caller),
      marked = w.get(victim)
    if (spotter && marked) sendStrike(w, spotter, type, count, marked, approach(w, target).start)
    return
  }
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
    const s = service(e),
      d = s.designation
    // 0x41dced. Start the recharge only when the last live member has
    // left the map or been shot down. A wreck has already left the team.
    if (
      d &&
      d.finished === undefined &&
      ![...w.entities()].some((a) => a.parts.service?.sortie?.caller === e.id)
    )
      d.finished = w.tick
    const flight = s.sortie
    if (!flight) continue
    const at = position(e)
    if (
      flight.until <= w.tick ||
      (!flight.course && flight.returning && distanceSquared(at, flight.exit) <= CELL ** 2)
    ) {
      w.remove(e.id)
      continue
    }
    if (flight.course) continue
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
// GENDEATH has MakeInfantry=0. The new unit belongs to the firing
// house and only enters play at the end of the animation (0x424934).
function emerge(w: GameWorld, economy: Economy) {
  if (!economy.mutations) return
  let cells: Occupation | undefined
  const type = Object.keys(w.rules.units).find((id) => tagged(w.rules, id, 'mutant'))
  economy.mutations = economy.mutations.filter((m) => {
    if (m.at > w.tick) return true
    if (!type) return false
    cells ??= new Occupation(w)
    const point = { x: m.x, y: m.y, ...(m.under ? { under: true as const } : {}) }
    for (const p of [point, ...ring(point)]) {
      if (!terrainSpeed(surface(w), w.rules.units[type]!.movement, p)) continue
      const slot = cells.spawnSlot(p, m.owner, m.subcell)
      if (!slot) continue
      const actor = emitUnit(w, m.owner, type, p)
      service(actor).subcell = slot
      cells.put(actor, p)
      break
    }
    return false
  })
  if (!economy.mutations.length) delete economy.mutations
}

export function specials(w: GameWorld) {
  overflights(w)
  const economy = w.globals.economy!
  if (economy.dominatorUntil && economy.dominatorUntil <= w.tick) delete economy.dominatorUntil
  emerge(w, economy)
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
    if (strike.at === w.tick && !strike.travelers)
      w.emit('ability:activated', { owner, ability, ...target })
    if (strike.payload && ability === 'storm') {
      if (weather(w, strike)) economy.strikes[keep++] = strike
      continue
    }
    if (strike.payload && (ability === 'control' || ability === 'strike' || ability === 'mutate')) {
      detonate(w, strike, target)
      if (ability !== 'control') continue
    }
    if (ability === 'airdrop' || ability === 'scan') {
      if (ability === 'airdrop') airdrop(w, owner, target, strike.dropCount)
      else economy.scans.push({ owner, target, range, until: w.tick + 180 })
      w.emit('ability:impact', { owner, ability, ...target })
      continue
    }
    if (ability === 'teleport') {
      displaceGroup(w, origin, target, source, strike.travelers ?? freezeGroup(w, origin, range, w.tick))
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
        ability === 'force' && w.rules.strategy!.timing
          ? !withinForceShield(w.rules, origin, position(actor), d, range)
          : square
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
        if (w.rules.strategy!.timing && airborne(w, actor)) continue
        if (d.group === 'infantry' || tagged(w.rules, actor.type, 'organic'))
          injure(w, actor, actor.parts.health.hp, source, true, undefined, undefined, false, true)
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
        if (w.rules.strategy!.timing && (airborne(w, actor) || d.jumpjet?.balloon)) continue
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
