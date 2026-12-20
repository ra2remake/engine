import { tagged } from './base.js'
import { planStep, maxPlanSteps } from './plan.js'
import type { PlanStep } from './plan.js'
import { pullPosition } from './displacement.js'
import { building, driveable, repairBay } from './foundation.js'
import { allied, same } from './model.js'
import { surface, footprint, landedEmplacement } from './base.js'
import { lanes, specials } from './strategy.js'
import { canonical, check, identifier, integer, record } from '../../packages/contracts/data.js'
import type { System } from '../../packages/simulation/world.js'
import type { GameWorld, Point, Tactics } from './model.js'
import { CELL, PARACHUTE_TICKS, DIAGONAL, inside, terrainSpeed } from './model.js'

function validatePoint(w: GameWorld, p: Point) {
  integer(p.x, 'x')
  integer(p.y, 'y')
  check(inside(w.rules.map, p), 'OUT_OF_BOUNDS')
}

function validateStep(w: GameWorld, step: PlanStep) {
  check(record(step) && record(step.args), 'INVALID_PLAN')
  const clean = planStep(step.type, step.args)
  check(clean && canonical(clean) === canonical(step), 'INVALID_PLAN')
  const { target, x, y, fromX, fromY } = clean.args
  // Dead targets may remain until their step is reached. A plan must never
  // refer to a future entity id or supply an out-of-map destination.
  if (target !== undefined) integer(target, 'plan.target', 1, w.state.nextEntityId - 1)
  if (x !== undefined) validatePoint(w, { x, y: y! })
  if (fromX !== undefined) validatePoint(w, { x: fromX, y: fromY! })
}

// Validate cross-references before exposing a newly created or restored game.
// A projectile is allowed to outlive its shooter, an attack order is not
// allowed to target a removed entity. Friendly fire requires an explicit order.
export const validate: System<Tactics> = {
  id: 'world:validation',
  version: '1',
  validate(w) {
    const { rules, state } = w
    check(canonical(rules.map.players) === canonical(state.players), 'PLAYER_MISMATCH')
    const payloads: typeof w.globals.shots = []
    const positions = new Set<string>()
    const ramps = new Map<string, number>(),
      vehicles = new Map<string, number>()
    const foundations = new Set<string>(),
      aprons = new Set<string>()
    const infantry = new Map<string, Set<number>>()
    if (rules.strategy) {
      const eco = w.globals.economy
      check(eco && rules.map.match, 'MISSING_ECONOMY')
      for (const f of eco.flashes ?? []) {
        validatePoint(w, f)
        check(state.players.includes(f.owner), 'INVALID_FLASH_OWNER')
        integer(f.width, 'flash.width', 1, rules.map.width - f.x)
        integer(f.height, 'flash.height', 1, rules.map.height - f.y)
        integer(f.until, 'flash.until', 1)
      }
      for (const id of state.players) {
        if (
          rules.map.match.fogOfWar === false &&
          (!rules.map.match.explored || eco.houses[id]?.shroudedAt)
        ) {
          const words = eco.exploration?.[id]
          check(
            Array.isArray(words) && words.length === Math.ceil((rules.map.width * rules.map.height) / 32),
            'INVALID_EXPLORATION',
          )
          for (const word of words) integer(word, 'exploration', 0, 0xffffffff)
        } else check(!eco.exploration?.[id], 'UNEXPECTED_EXPLORATION')
        const h = eco.houses[id]
        check(
          h && h.faction === rules.map.match.factions[id] && h.country === rules.map.match.countries[id],
          'INVALID_HOUSE',
        )
        if (h.primary)
          for (const [name, ref] of Object.entries(h.primary)) {
            check(
              lanes.some((l) => l === name && l !== 'defense' && l !== 'structure'),
              'INVALID_PRIMARY',
            )
            integer(ref, 'primary', 1, state.nextEntityId - 1)
          }
        integer(h.credits, 'credits')
        if (h.oreRemainder !== undefined)
          integer(h.oreRemainder, 'oreRemainder', 1, (rules.strategy!.depositUnitsPerLoad ?? 1) - 1)
        integer(h.passiveIncome, 'passiveIncome')
        integer(h.revealUntil, 'recon expiry')
        if (h.shroudedAt !== undefined) integer(h.shroudedAt, 'shroud tick', 1, state.nextTick)
        for (const lane of lanes) {
          const jobs = h.queues[lane]
          check(
            Array.isArray(jobs) && jobs.length <= (lane === 'structure' || lane === 'defense' ? 1 : 30),
            'INVALID_QUEUE',
          )
          for (const job of jobs) {
            const d = rules.strategy.products[job.type]
            check(d && d.group === lane, 'INVALID_PRODUCT')
            check(
              job.offline === undefined || (job.offline === true && job.stuck === true),
              'INVALID_JOB_STATE',
            )
            integer(job.work, 'progress', 0, d.time * 1000)
            integer(job.cost, 'cost', 0, rules.units[job.type]!.cost)
            check(job.paid === Math.floor((job.cost * job.work) / (d.time * 1000)), 'INVALID_PAYMENT')
          }
        }
      }
      for (const [key, item] of Object.entries(eco.crates)) {
        validatePoint(w, item)
        check(String(item.y * rules.map.width + item.x) === key, 'BAD_CRATE')
        integer(item.reward, 'crate type', 0, 18)
      }
      for (const [key, damage] of Object.entries(eco.wallDamage)) {
        const type = rules.map.match.obstacles[Number(key)]
        check(type, 'UNKNOWN_OBSTACLE')
        integer(damage, 'wall damage', 1, rules.units[type]!.hp)
      }
      for (const item of eco.crashes ?? []) {
        validatePoint(w, item.at)
        integer(item.source, 'crash.source', 1)
        integer(item.due, 'crash.due', w.tick, w.tick + 120)
        integer(item.damage, 'crash.damage', 1)
      }
      for (const [key, damage] of Object.entries(eco.bridgeDamage)) {
        check(
          rules.map.match.bridges[Number(key)]?.keys.every((k) => eco.bridgeDamage[k] === damage),
          'BAD_BRIDGE_SECTION',
        )
        integer(damage, 'bridge damage', 1, rules.strategy.bridgeStrength)
      }
      if (eco.radiationNext !== undefined) integer(eco.radiationNext, 'radiation timer')
      for (const site of eco.hazards) {
        if (!site.radiation) continue
        validatePoint(w, site.at)
        const rad = site.radiation
        check(
          rules.strategy.weapons[identifier(rad.weapon)]?.radiation === rad.level,
          'INVALID_RADIATION',
        )
        integer(rad.start, 'radiation start', 0, w.tick)
        integer(site.range, 'radiation radius', 1, 64)
        check(
          site.until === rad.start + rad.level * rules.strategy.radiationScale,
          'INVALID_RADIATION_END',
        )
      }
      for (const event of eco.strikes) {
        validatePoint(w, event.origin)
        validatePoint(w, event.target)
        integer(event.at, 'launch tick')
        check(
          specials.includes(event.ability) && state.players.includes(event.owner),
          'INVALID_SUPER_WEAPON',
        )
        if (event.payload) check(rules.weapons[identifier(event.payload)], 'INVALID_PAYLOAD')
        if (event.clouds) {
          check(
            event.ability === 'storm' &&
              event.payload &&
              event.clouds.length <= 2 * (rules.strategy.stormWindup * 2 + 1),
            'INVALID_STORM',
          )
          for (const cloud of event.clouds) {
            validatePoint(w, cloud)
            integer(
              cloud.at,
              'lightning tick',
              event.at,
              event.at + rules.strategy.stormDuration + rules.strategy.stormWindup,
            )
          }
        }
      }
      for (const [key, f] of Object.entries(eco.deposits)) {
        validatePoint(w, f)
        check(
          String(f.y * rules.map.width + f.x) === key && (f.kind === 'ore' || f.kind === 'gem'),
          'BAD_DEPOSIT',
        )
        integer(f.amount, 'amount', 1, rules.strategy.capacity)
      }
    }
    for (const e of w.entities()) {
      const def = rules.units[e.type]
      check(def, 'MISSING_UNIT ' + e.type)
      check((rules.strategy && e.owner === 0) || state.players.includes(e.owner), 'INVALID_OWNER')
      const { position: p, health, weapon, motor, order, control } = e.parts
      validatePoint(w, p)
      const beam = e.parts.service?.lift
      const missile = e.parts.missile
      if (missile) {
        const { from, launch, shot } = missile
        validatePoint(w, from)
        integer(launch, 'launch', 0, w.tick)
        check(
          !beam &&
            rules.strategy?.weapons[shot.weapon]?.missile === e.type &&
            order.kind === 'idle' &&
            shot.owner === e.owner &&
            shot.due > launch,
          'INVALID_MISSILE',
        )
        payloads.push(shot)
      } else if (beam && rules.strategy) {
        const source = w.get(integer(beam.source, 'beam.source', 1))
        validatePoint(w, beam.origin)
        validatePoint(w, beam.end)
        integer(beam.start, 'beam.start', 0, w.tick)
        integer(beam.step, 'beam.step', 0, Math.max(rules.map.width, rules.map.height))
        check(
          source &&
            source.id !== e.id &&
            source.parts.order.kind === 'attack' &&
            source.parts.order.target === e.id &&
            same(source.parts.position, beam.end) &&
            rules.strategy.weapons[identifier(beam.weapon)]?.effect === 'tractor' &&
            ['vehicle', 'naval'].includes(rules.strategy.products[e.type]!.group) &&
            order.kind === 'idle' &&
            !motor.next &&
            same(p, pullPosition(beam, beam.step)),
          'INVALID_TRACTOR',
        )
      } else check(terrainSpeed(surface(w), def.movement, p) > 0, 'INVALID_CELL')
      const d = rules.strategy?.products[e.type]
      if (d) {
        const s = e.parts.service
        check(s && s.passengers.length <= d.occupants, 'INVALID_SERVICE')
        if (s.attacker !== undefined) integer(s.attacker, 'attacker', 1, state.nextEntityId - 1)
        if (s.surfacedUntil !== undefined) {
          integer(s.surfacedUntil, 'surfacedUntil', 0, w.tick + 60)
          check(def.tags.includes('surface-on-fire'), 'INVALID_SURFACE')
        }
        if (s.structuralBeam !== undefined) {
          const victim = w.get(s.lastTarget)
          check(
            def.tags.includes('magnet') &&
              order.kind === 'attack' &&
              order.target === s.lastTarget &&
              victim &&
              building(rules.strategy!.products[victim.type]!) &&
              rules.weapons[s.structuralBeam] &&
              def.weapons.concat([d.secondary, d.eliteSecondary]).includes(s.structuralBeam),
            'INVALID_MAGNETIC_LINK',
          )
        }
        if (s.flightHeading !== undefined) integer(s.flightHeading, 'flightHeading', 0, 7)
        if (s.halt) {
          validatePoint(w, s.halt.from)
          validatePoint(w, s.halt.to)
          integer(s.halt.credit, 'halt.credit', 1, DIAGONAL * 100 + CELL)
          check(
            !motor.next &&
              same(s.halt.from, p) &&
              Math.max(Math.abs(p.x - s.halt.to.x), Math.abs(p.y - s.halt.to.y)) === 1 &&
              terrainSpeed(surface(w), def.movement, s.halt.to) > 0,
            'INVALID_HALT',
          )
        }
        if (s.plan !== undefined) {
          const plan = s.plan
          check(
            e.owner &&
              record(plan) &&
              Array.isArray(plan.remaining) &&
              plan.remaining.length > 0 &&
              plan.remaining.length < maxPlanSteps,
            'INVALID_PLAN',
          )
          integer(plan.started, 'plan.started', 0, w.tick)
          if (plan.active !== null) validateStep(w, plan.active)
          for (const step of plan.remaining) validateStep(w, step)
        }
        if (s.buildUntil !== undefined) {
          check(d.buildup, 'INVALID_CONSTRUCTION')
          integer(s.buildUntil, 'buildUntil', w.tick, w.tick + d.buildup)
        }
        if (s.coverAt !== undefined) integer(s.coverAt, 'coverAt', 0, w.tick + (d.camouflageDelay ?? 0))
        if (s.disguise)
          check(
            rules.units[e.type]!.tags.includes('disguise') &&
              state.players.includes(s.disguise.owner) &&
              rules.strategy.products[s.disguise.type]?.group === 'infantry',
            'INVALID_DISGUISE',
          )
        if (s.pad !== undefined) integer(s.pad, 'pad', 0, 399)
        if (s.gate) {
          integer(s.gate.start, 'gate.start', 0, w.tick)
          integer(s.gate.end, 'gate.end', w.tick, s.gate.start + (d.gateTime ?? 0))
          check(typeof s.gate.air === 'boolean', 'INVALID_GATE')
        }
        if (s.takeoff) {
          integer(s.takeoff.start, 'takeoff.start', 0, w.tick)
          integer(s.takeoff.end, 'takeoff.end', w.tick, s.takeoff.start + 900)
          integer(s.takeoff.climb, 'takeoff.climb', s.takeoff.start, s.takeoff.end)
        }
        if (s.hull !== undefined) integer(s.hull, 'hull', 0, 255)
        if (s.repairSuppressed !== undefined)
          check(
            s.repairSuppressed === true && d.repairable && !s.repairing && rules.map.match?.autoRepair,
            'INVALID_REPAIR',
          )
        if (s.mission?.kind === 'gather' && s.mission.depot !== undefined)
          integer(s.mission.depot, 'gather.depot', 1)
        if (s.mission?.kind === 'escort') {
          const target = integer(s.mission.target, 'escort.target', 1)
          check(def.speed && target !== e.id && w.get(target), 'INVALID_ESCORT')
        }
        if (s.oreTarget) validatePoint(w, s.oreTarget)
        if (s.healedAt !== undefined) integer(s.healedAt, 'heal tick', 0, w.tick)
        if (s.announced !== undefined)
          check(s.announced === true && def.tags.includes('superweapon'), 'INVALID_ANNOUNCEMENT')
        if (s.droppingUntil !== undefined)
          integer(s.droppingUntil, 'landing', 0, w.tick + PARACHUTE_TICKS)
        if (s.sortie?.approach) {
          integer(s.sortie.approach.heading, 'approach direction', 0, 7)
          integer(s.sortie.approach.start, 'approach start', 0, w.tick)
        }
        if (s.sortie) {
          if (s.sortie.caller !== undefined) {
            integer(s.sortie.caller, 'sortie.caller', 1, state.nextEntityId - 1)
            check(
              def.movement === 'air' &&
                d.ammo > 0 &&
                Object.values(rules.strategy!.products).some((p) => p.strikeTeam?.aircraft === e.type),
              'INVALID_STRIKE_AIRCRAFT',
            )
          }
          validatePoint(w, s.sortie.target)
          validatePoint(w, s.sortie.exit)
          integer(s.sortie.range, 'sortie.range', 0)
          integer(s.sortie.until, 'sortie.until', 1)
          if (!s.sortie.caller)
            check(def.movement === 'air' && def.tags.includes('recon-plane'), 'BAD_SORTIE')
        }
        if (s.replacements) {
          check(!!d.worker && s.replacements.length <= d.workers, 'INVALID_WORKFORCE')
          for (const due of s.replacements) integer(due, 'replacement', 0)
        }
        if (s.neutral) check(['special', 'neutral', 'civilian'].includes(s.neutral), 'BAD_NEUTRAL')
        if (s.retaliation) integer(s.retaliation, 'retaliation', 1, state.nextEntityId - 1)
        if (s.mission?.kind === 'exit') {
          validatePoint(w, s.mission.target)
          if (s.mission.rally) validatePoint(w, s.mission.rally)
          check(s.factory > 0, 'INVALID_EXIT')
        }
        integer(s.cargo, 'load', 0, d.storage)
        if (s.partialLoad !== undefined)
          integer(s.partialLoad, 'partialLoad', 1, (rules.strategy!.depositUnitsPerLoad ?? 1) - 1)
        if (s.creditRemainder !== undefined)
          integer(s.creditRemainder, 'creditRemainder', 1, (rules.strategy!.depositUnitsPerLoad ?? 1) - 1)
        if (s.origin !== undefined)
          check(s.origin === 'survivor' || s.origin === 'airdrop', 'INVALID_UNIT_ORIGIN')
        if (s.hangar) {
          check(d.airWing && s.hangar.length === d.airWing.size, 'INVALID_HANGAR')
          for (const [slot, bay] of s.hangar.entries()) {
            integer(bay.plane, 'carrier.plane', 0, state.nextEntityId - 1)
            integer(bay.hp, 'carrier.hp', 1, rules.units[d.airWing.type]!.hp)
            integer(bay.xp, 'carrier.xp', 0)
            integer(bay.readyAt, 'carrier.readyAt', 0)
            const plane = bay.plane ? w.get(bay.plane) : undefined
            if (plane)
              check(
                plane.type === d.airWing.type &&
                  plane.parts.service?.wing?.carrier === e.id &&
                  plane.parts.service.wing.slot === slot,
                'INVALID_CARRIER_PLANE',
              )
          }
        }
        if (s.wing) {
          const ship = w.get(integer(s.wing.carrier, 'wing.carrier', 1, state.nextEntityId - 1))
          const slot = integer(s.wing.slot, 'wing.slot', 0, 11)
          check(
            def.movement === 'air' && (!ship || ship.parts.service?.hangar?.[slot]?.plane === e.id),
            'INVALID_WING',
          )
        }
        integer(s.ammo, 'ammo', 0, d.ammo)
        integer(s.charge, 'charge', 0, d.charge)
        integer(s.xp, 'experience')
        if (s.bomb) {
          integer(s.bomb.due, 'timed charge')
          integer(s.bomb.source, 'source', 1, state.nextEntityId - 1)
          if (s.bomb.weapon)
            check(
              !!rules.weapons[identifier(s.bomb.weapon)] &&
                !!s.bomb.owner &&
                state.players.includes(s.bomb.owner),
              'INVALID_CHARGE',
            )
        }
        if (s.patrol) {
          identifier(s.patrol.team)
          validatePoint(w, s.patrol.origin)
          validatePoint(w, s.patrol.target)
          integer(s.patrol.resume, 'patrol tick', 0)
          integer(s.patrol.back, 'back', 0, 9000)
          integer(s.patrol.wait, 'wait', 0, 9000)
        }
        if (s.siphon) {
          integer(s.siphon.source, 'source', 1, state.nextEntityId - 1)
          integer(s.siphon.next, 'drain interval')
          integer(s.siphon.until, 'drain expiry')
          check(
            rules.strategy?.weapons[identifier(s.siphon.weapon)]?.effect === 'drain',
            'INVALID_SIPHON',
          )
        }
        if (s.radiateAt !== undefined) integer(s.radiateAt, 'radiation cooldown')
        if (s.forceShield !== undefined) check(typeof s.forceShield === 'boolean', 'INVALID_SHIELD')
        if (s.gunner !== undefined) integer(s.gunner, 'firing seat', 0, d.occupants)
        for (const boost of [s.speedBoost, s.armorBoost, s.attackBoost])
          integer(boost, 'crate modifier', 1, 1000)
        for (const r of s.route) integer(r, 'route', 0, rules.map.width * rules.map.height * 2 - 1)
        for (const a of s.passengers) {
          check(rules.units[a.type] && state.players.includes(a.owner), 'INVALID_PASSENGER')
          integer(a.hp, 'hp', 1, rules.units[a.type]!.hp)
          integer(a.xp, 'experience')
          if (a.charge) {
            integer(a.charge.boarded, 'embarked', 0, w.tick)
            integer(a.charge.bomb.due, 'paused charge', a.charge.boarded)
            integer(a.charge.bomb.source, 'source', 1, state.nextEntityId - 1)
            if (a.charge.bomb.weapon)
              check(
                !!rules.weapons[identifier(a.charge.bomb.weapon)] &&
                  !!a.charge.bomb.owner &&
                  state.players.includes(a.charge.bomb.owner),
                'INVALID_BOMB',
              )
          }
          if (a.resume !== undefined) validateStep(w, a.resume)
          if (a.disguise)
            check(
              rules.units[a.type]!.tags.includes('disguise') &&
                state.players.includes(a.disguise.owner) &&
                rules.strategy.products[a.disguise.type]?.group === 'infantry',
              'INVALID_DISGUISE',
            )
        }
      }
      const landed = landedEmplacement(rules, e)
      if (landed) {
        const airKey = 'air:' + p.x + ',' + p.y
        check(
          def.movement === 'air' && terrainSpeed(rules, 'track', p) > 0 && !positions.has(airKey),
          'INVALID_LANDING',
        )
        positions.add(airKey)
      }
      const bay = d && def.tags.includes('depot') ? repairBay(p, d) : null
      for (const at of footprint(p, d ?? { width: 1, height: 1 })) {
        validatePoint(w, at)
        if (beam || missile) continue
        if (rules.map.match && (def.movement !== 'air' || landed)) {
          const index = at.y * rules.map.width + at.x,
            type = rules.map.match.obstacles[index]
          check(
            !type || w.globals.economy!.wallDamage[index] === rules.units[type]!.hp,
            'BLOCKED_BY_WALL',
          )
        }
        const key =
          (p.under ? 'under:' : def.movement === 'air' && !landed ? 'air:' : '') + at.x + ',' + at.y
        if (d && ['civilian', 'structure', 'defense'].includes(d.group)) {
          check(!foundations.has(key), 'OVERLAPPING_FOUNDATIONS ' + key)
          foundations.add(key)
          if (driveable(p, d, at) || (bay && same(bay, at))) {
            if (d.exit && d.producers.includes('vehicle')) {
              ramps.set(key, e.id)
              check(!vehicles.has(key) || vehicles.get(key) === e.id, 'INVALID_RAMP ' + key)
            }
            check(!infantry.has(key), 'OCCUPIED ' + key)
            aprons.add(key)
            continue
          }
        }
        if (d?.group === 'vehicle' && (def.movement !== 'air' || landed)) {
          const active = e.parts.service!
          const factory = active.mission?.kind === 'exit' ? active.factory : 0
          vehicles.set(key, factory)
          check(!ramps.has(key) || ramps.get(key) === factory, 'INVALID_RAMP ' + key)
        }
        if (
          d?.group === 'infantry' &&
          e.parts.service?.mission?.kind === 'exit' &&
          def.movement !== 'air'
        ) {
          const host = w.get(e.parts.service.factory)
          if (host) {
            const box = rules.strategy!.products[host.type]!,
              origin = host.parts.position
            if (
              box.producers.includes('infantry') &&
              at.x >= origin.x &&
              at.y >= origin.y &&
              at.x < origin.x + box.width &&
              at.y < origin.y + box.height
            )
              continue
          }
        }
        check(!positions.has(key), 'OCCUPIED ' + key)
        if (d?.group === 'infantry' && def.movement !== 'air') {
          check(!aprons.has(key), 'OCCUPIED ' + key)
          const occupied = infantry.get(key) ?? new Set<number>()
          const slot = e.parts.service!.subcell
          check([2, 3, 4].includes(slot) && !occupied.has(slot), 'INVALID_INFANTRY_SLOT ' + key)
          occupied.add(slot)
          infantry.set(key, occupied)
        } else {
          check(!infantry.has(key), 'OCCUPIED ' + key)
          positions.add(key)
        }
      }
      integer(health.hp, 'hp', 1, def.hp)
      integer(weapon.heat, 'heat', 0, def.thresholds.at(-1) ?? 0)
      integer(weapon.readyAt, 'readyAt')
      if (weapon.fireAt !== null) {
        integer(weapon.fireAt, 'fireAt', w.tick)
        check(
          order.kind === 'attack' ||
            order.kind === 'bombard' ||
            (!!rules.strategy && def.tags.includes('opportunity')),
          'INVALID_WINDUP',
        )
      }
      integer(motor.credit, 'credit', 0, DIAGONAL * 100 + CELL)
      if (motor.next !== null) {
        validatePoint(w, motor.next)
        const dx = Math.abs(p.x - motor.next.x),
          dy = Math.abs(p.y - motor.next.y)
        check(
          Math.max(dx, dy) === 1 &&
            (rules.map.diagonal || dx + dy === 1) &&
            terrainSpeed(surface(w), def.movement, motor.next) > 0,
          'INVALID_STEP',
        )
      }
      const { controller, links, originalOwner, overloadAt } = control
      check(
        (rules.strategy && originalOwner === 0) || state.players.includes(originalOwner),
        'INVALID_PREVIOUS_OWNER',
      )
      check(Array.isArray(links) && links.length === new Set(links).size, 'INVALID_LINKS')
      if (overloadAt !== null) integer(overloadAt, 'overloadAt', w.tick)
      if (controller !== null) {
        const owner = w.get(controller)
        check(
          owner && owner.owner === e.owner && owner.parts.control.links.includes(e.id),
          'MISSING_CONTROLLER',
        )
        check(
          !links.length &&
            (!def.immune ||
              !!(
                d &&
                !def.tags.includes('psi-immune') &&
                rules.units[owner.type]!.weapons.some(
                  (id) => rules.strategy!.weapons[id]!.effect === 'psi-building',
                )
              )) &&
            originalOwner !== e.owner,
          'INVALID_CAPTIVE',
        )
      } else check(originalOwner === e.owner, 'OWNER_MISMATCH')
      if (links.length) {
        check(
          def.weapons.some((id) => {
            const spec = rules.weapons[id]!
            return spec.mode === 'control' && (spec.unlimited || links.length <= spec.damage)
          }),
          'INVALID_CONTROL_CAPACITY',
        )
        for (const id of links)
          check(w.get(id)?.parts.control.controller === e.id, 'MISSING_CONTROLLED_UNIT')
      }
      if (order.kind === 'move') {
        validatePoint(w, order.destination)
        check(def.speed && terrainSpeed(surface(w), def.movement, order.destination) > 0, 'INVALID_MOVE')
      } else if (order.kind === 'bombard') {
        check(
          rules.strategy && (def.weapons.length || e.parts.service?.passengers.length || d?.secondary),
          'INVALID_BOMBARD',
        )
        check(
          order.obstacle === undefined ||
            (order.obstacle === true &&
              rules.map.match?.obstacles[order.destination.x + rules.map.width * order.destination.y]),
          'INVALID_OBSTACLE_TARGET',
        )
        validatePoint(w, order.destination)
      } else if (order.kind === 'attack') {
        const target = w.get(integer(order.target, 'order.target', 1))
        check(
          (def.weapons.length || e.parts.service?.passengers.length || d?.secondary) &&
            target &&
            target.id !== e.id &&
            (order.force === undefined || (!!rules.strategy && order.force === true)) &&
            (!allied(rules, target.owner, e.owner) ||
              order.force === true ||
              // A sonic rescue can finish after movement, before the order is cleared next tick.
              (!!rules.strategy &&
                tagged(rules, e.type, 'dolphin') &&
                rules.strategy.products[target.type]?.group === 'naval') ||
              ((e.parts.service?.chaosUntil ?? 0) >= w.tick && !!rules.strategy)),
          'INVALID_ATTACK_TARGET',
        )
      } else check(order.kind === 'idle', 'UNKNOWN_ORDER')
    }
    for (const shot of [...w.globals.shots, ...payloads]) {
      validatePoint(w, shot)
      check(
        rules.weapons[identifier(shot.weapon)] &&
          (rules.strategy || rules.weapons[shot.weapon]!.speed) &&
          (state.players.includes(shot.owner) || (!!rules.strategy && shot.owner === 0)),
        'INVALID_SHOT',
      )
      integer(shot.source, 'source', 1, state.nextEntityId - 1)
      integer(shot.due, 'due', w.tick)
      if (shot.fragment !== undefined) check(shot.fragment === true && rules.strategy, 'BAD_FRAGMENT')
      if (shot.target !== undefined) integer(shot.target, 'target', 1, state.nextEntityId - 1)
      if (shot.intended !== undefined) integer(shot.intended, 'intended', 1, state.nextEntityId - 1)
      if (shot.special !== undefined)
        check(['storm', 'control', 'strike'].includes(shot.special), 'INVALID_SPECIAL_SHOT')
      if (shot.multiplier !== undefined) integer(shot.multiplier, 'multiplier', 0, 1000000)
    }
    const { scores, triggers, winners, flags } = w.globals
    check(record(scores) && Object.keys(scores).length === state.players.length, 'INVALID_SCORES')
    for (const p of state.players) integer(scores[p], 'score')
    check(Array.isArray(winners) && winners.every((id) => state.players.includes(id)), 'INVALID_WINNERS')
    check(record(flags), 'INVALID_FLAGS')
    for (const [key, v] of Object.entries(flags)) integer(v, identifier(key))
    check(
      record(triggers) && Object.keys(triggers).length === rules.map.triggers.length,
      'INVALID_TRIGGER_SET',
    )
    for (const t of rules.map.triggers) {
      const item = triggers[t.id]
      check(item && typeof item.enabled === 'boolean', 'INVALID_TRIGGER_STATE ' + t.id)
      if (item.due !== undefined) integer(item.due, 'trigger due', w.tick)
      integer(item.count, 'trigger.count', 0, t.once ? 1 : undefined)
    }
  },
}
