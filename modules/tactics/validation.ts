import { infantryDoor } from './foundation.js'
import { canCharge } from './interaction.js'
import { tagged } from './base.js'
import { stagePayment } from './timing.js'
import { deploymentReady } from './flight.js'
import { planStep, maxPlanSteps } from './plan.js'
import type { PlanStep } from './plan.js'
import { pulledCell } from './magnetic.js'
import { pullPosition } from './displacement.js'
import { building, driveable, repairBay, mineDoor } from './foundation.js'
import { allied, same } from './model.js'
import { surface, footprint, airborneBalloon, landedEmplacement } from './base.js'
import { lanes, specials, queueLimit } from './strategy.js'
import { canonical, check, identifier, integer, record } from '../../packages/contracts/data.js'
import type { System } from '../../packages/simulation/world.js'
import type { GameWorld, Point, Tactics } from './model.js'
import { descentTicks } from './parachute.js'
import { heatLimit } from './gattling.js'
import { CELL, DIAGONAL, inside, terrainSpeed } from './model.js'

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
    const mineDoors = new Map<string, Set<number>>()
    if (rules.strategy) {
      const eco = w.globals.economy
      check(eco && rules.map.match, 'MISSING_ECONOMY')
      if (eco.detectors) {
        const { sites, marks } = eco.detectors
        check(rules.strategy.timing && Array.isArray(sites) && Array.isArray(marks), 'INVALID_DETECTORS')
        const ids = new Set<number>()
        for (const site of sites) {
          validatePoint(w, site)
          integer(site.id, 'sensor.site', 1, state.nextEntityId - 1)
          check(
            !ids.has(site.id) &&
              state.players.includes(site.owner) &&
              rules.strategy.products[site.type] &&
              building(rules.strategy.products[site.type]!),
            'INVALID_SENSOR_SITE',
          )
          ids.add(site.id)
        }
        for (const m of marks) {
          validatePoint(w, m)
          integer(m.radius, 'sensor.radius', 1, 127)
          integer(m.count, 'sensor.count', -state.nextEntityId, state.nextEntityId)
          check(
            m.count !== 0 && state.players.includes(m.owner) && typeof m.disguise === 'boolean',
            'INVALID_SENSOR_MARK',
          )
        }
      }
      for (const m of eco.mutations ?? []) {
        validatePoint(w, m)
        check(rules.strategy.mutationFrames && state.players.includes(m.owner), 'INVALID_MUTATION')
        integer(m.subcell, 'mutation.subcell', 2, 4)
        integer(m.at, 'mutation.at', state.nextTick, state.nextTick + rules.strategy.mutationFrames)
      }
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
          check(Array.isArray(jobs) && jobs.length <= queueLimit(lane), 'INVALID_QUEUE')
          for (const job of jobs) {
            const d = rules.strategy.products[job.type]
            check(d && d.group === lane, 'INVALID_PRODUCT')
            check(
              job.offline === undefined || (job.offline === true && job.stuck === true),
              'INVALID_JOB_STATE',
            )
            integer(job.work, 'progress', 0, d.time * 1000)
            if (job.stageTicks !== undefined) {
              check(d.factoryTiming && job.work < d.time * 1000, 'INVALID_FACTORY_TIMER')
              integer(job.stageTicks, 'factory timer', 1, 254)
            }
            integer(job.cost, 'cost', 0, rules.units[job.type]!.cost)
            const full = d.time * 1000
            if (d.factoryTiming) {
              const stages = d.factoryTiming.stages
              const completed = job.work / (full / stages)
              check(Number.isInteger(completed), 'INVALID_FACTORY_STAGE')
              check(job.paid === stagePayment(job.cost, completed, stages), 'INVALID_PAYMENT')
            } else check(job.paid === Math.floor((job.cost * job.work) / full), 'INVALID_PAYMENT')
          }
        }
      }
      if (eco.rubble) {
        check(record(eco.rubble) && rules.strategy?.timing, 'BAD_RUBBLE')
        for (const [key, item] of Object.entries(eco.rubble)) {
          validatePoint(w, item)
          const d = rules.strategy.products[identifier(item.type)]!
          check(
            d &&
              building(d) &&
              !d.noRubbleArt &&
              rules.units[item.type]!.tags.includes('rubble') &&
              String(item.y * rules.map.width + item.x) === key &&
              item.x + d.width <= rules.map.width &&
              item.y + d.height <= rules.map.height,
            'BAD_RUBBLE',
          )
        }
      }
      for (const [key, item] of Object.entries(eco.crates)) {
        validatePoint(w, item)
        check(String(item.y * rules.map.width + item.x) === key, 'BAD_CRATE')
        if (!rules.strategy?.timing || item.reward !== 255) integer(item.reward, 'crate type', 0, 18)
        if (item.expires !== undefined) integer(item.expires, 'crate expiry', 1)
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
        const fresh = rules.strategy.weapons[identifier(rad.weapon)]?.radiation
        integer(rad.level, 'radiation level', 1)
        check(
          fresh && (rules.strategy.timing ? rad.level >= fresh : rad.level === fresh),
          'INVALID_RADIATION',
        )
        integer(rad.start, 'radiation start', 0, w.tick)
        integer(site.range, 'radiation radius', rules.strategy.timing ? 0 : 1, 64)
        integer(site.until, 'radiation end', rad.start + 1)
        check(
          site.until === rad.start + rad.level * rules.strategy.radiationScale,
          'INVALID_RADIATION_END',
        )
      }
      if (eco.dominatorUntil !== undefined) integer(eco.dominatorUntil, 'dominator end', state.nextTick)
      for (const event of eco.strikes) {
        if (event.travelers) {
          check(
            event.ability === 'teleport' &&
              Array.isArray(event.travelers) &&
              new Set(event.travelers).size === event.travelers.length,
            'INVALID_TRANSFER',
          )
          for (const id of event.travelers) {
            integer(id, 'traveler', 1)
            const member = w.get(id)
            if (member)
              check(
                !member.parts.missile &&
                  !building(rules.strategy.products[member.type]!) &&
                  member.parts.service!.frozenUntil === event.at + 1,
                'INVALID_TRAVELER',
              )
          }
        }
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
      if (eco.mineDue) {
        const vents = new Set(rules.map.match!.mines.map((p) => String(p.y * rules.map.width + p.x)))
        for (const [cell, due] of Object.entries(eco.mineDue)) {
          check(rules.strategy.timing?.mineChance && vents.has(cell), 'BAD_MINE_TIMER')
          integer(due, 'mine timer', state.nextTick, state.nextTick + rules.strategy.mineDelay)
        }
      }
      for (const [key, f] of Object.entries(eco.deposits)) {
        validatePoint(w, f)
        check(
          String(f.y * rules.map.width + f.x) === key && (f.kind === 'ore' || f.kind === 'gem'),
          'BAD_DEPOSIT',
        )
        integer(f.amount, 'amount', rules.strategy.timing?.slaveMiner ? 0 : 1, rules.strategy.capacity)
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
        if (missile.heading !== undefined) integer(missile.heading, 'launch heading', 0, 255)
        if (missile.second !== undefined) check(missile.second === true, 'INVALID_MISSILE_RAIL')
        if (missile.targetHeight !== undefined) integer(missile.targetHeight, 'target height', 0, 2000000)
        if (missile.offset) {
          integer(missile.offset.x, 'missile.offset.x', -w.rules.map.width, w.rules.map.width)
          integer(missile.offset.y, 'missile.offset.y', -w.rules.map.height, w.rules.map.height)
        }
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
        if (beam.focus !== undefined) {
          integer(beam.focus, 'beam.focus', 1, state.nextEntityId - 1)
          check(beam.focus !== e.id, 'INVALID_TRACTOR')
        }
        validatePoint(w, beam.origin)
        validatePoint(w, beam.end)
        integer(beam.start, 'beam.start', 0, w.tick)
        integer(beam.step, 'beam.step', 0, Math.max(rules.map.width, rules.map.height))
        const c = beam.course,
          jet = rules.strategy.timing?.magnetic
        if (c) {
          check(jet && beam.step === 0, 'INVALID_TRACTOR')
          validatePoint(w, c.aim)
          integer(c.x, 'pull.x', 0, (rules.map.width - 1) * 256)
          integer(c.y, 'pull.y', 0, (rules.map.height - 1) * 256)
          integer(c.bearing, 'pull.bearing', 0, 65535)
          integer(c.remaining, 'pull.remaining', 0, 128)
          integer(c.step, 'pull.step', -32768, 32768)
          integer(c.speed, 'pull.speed', 0, jet.speed)
          integer(c.height, 'pull.height', 0, jet.height + jet.deviation + 64 * 104)
          integer(c.wobble, 'pull.wobble', 0, w.tick + 1)
          integer(c.fall, 'pull.fall', 0, w.tick + 1)
          if (c.released !== undefined) integer(c.released, 'pull.released', beam.start, w.tick)
          check(
            !c.fall || (c.released !== undefined && c.speed === 0 && same(c.aim, p)),
            'INVALID_TRACTOR',
          )
        }
        check(
          beam.source !== e.id &&
            (c?.released !== undefined ||
              (source &&
                source.parts.order.kind === 'attack' &&
                source.parts.order.target === e.id &&
                same(source.parts.position, beam.end))) &&
            rules.strategy.weapons[identifier(beam.weapon)]?.effect === 'tractor' &&
            ['vehicle', 'naval'].includes(rules.strategy.products[e.type]!.group) &&
            order.kind === 'idle' &&
            !motor.next &&
            same(p, c ? pulledCell(c) : pullPosition(beam, beam.step)),
          'INVALID_TRACTOR',
        )
      } else check(terrainSpeed(surface(w), def.movement, p) > 0, 'INVALID_CELL')
      const d = rules.strategy?.products[e.type]
      if (d) {
        const s = e.parts.service
        check(s && s.passengers.length <= d.occupants, 'INVALID_SERVICE')
        if (s.bunker) {
          const gate = s.bunker
          check(def.tags.includes('tankbunker') && s.passengers.length === 1, 'INVALID_BUNKER')
          validatePoint(w, gate.from)
          validatePoint(w, gate.door)
          integer(gate.start, 'bunker entry', 0, w.tick)
          integer(gate.entered, 'bunker door', gate.start, gate.start + 100000)
          integer(gate.aligned, 'bunker alignment', gate.entered, gate.entered + 100000)
          integer(gate.linked, 'bunker linked', gate.entered + 75, gate.entered + 210)
          integer(gate.heading, 'bunker heading', 0, 7)
          if (gate.initialHull !== undefined) integer(gate.initialHull, 'bunker hull', 0, 255)
          if (gate.speed !== undefined || gate.carry !== undefined || gate.track !== undefined) {
            integer(gate.speed, 'bunker speed', 1, 65536)
            integer(gate.carry, 'bunker carry', -65536, 65536)
            integer(gate.track, 'bunker track', 1, 65536)
          }
        }
        if (s.deckPhase !== undefined) integer(s.deckPhase, 'deckPhase', 0, 9)
        if (s.deckReady !== undefined) {
          check(
            !!d.airWing ||
              [...def.weapons, d.secondary].some(
                (k) => rules.strategy!.weapons[k]?.flight?.course?.initialPitch !== undefined,
              ),
            'INVALID_AIRWING',
          )
          integer(s.deckReady, 'deckReady', 0, w.tick + 20)
        }
        if (s.attacker !== undefined) integer(s.attacker, 'attacker', 1, state.nextEntityId - 1)
        if (s.surfacedUntil !== undefined) {
          const stages = rules.strategy!.cloakingStages ?? 9,
            speed = d.cloakingSpeed ?? 1
          const bound =
            (stages - 1) * speed +
            Math.max(2, rules.strategy!.cloakDelay ?? 17) +
            Math.ceil(stages / 2) * speed
          integer(s.surfacedUntil, 'surfacedUntil', 0, w.tick + bound)
          check(def.tags.includes('stealth') || s.cloak, 'INVALID_SURFACE')
          if (s.revealedAt !== undefined || s.recloakAt !== undefined) {
            integer(s.revealedAt, 'revealedAt', 0, s.surfacedUntil)
            integer(s.recloakAt, 'recloakAt', s.revealedAt!, s.surfacedUntil)
          }
        }
        if (s.chargeTarget !== undefined) {
          const target = w.get(integer(s.chargeTarget, 'chargeTarget', 1, state.nextEntityId - 1))
          check(
            order.kind === 'attack' &&
              order.target === s.chargeTarget &&
              target &&
              canCharge(rules, e, target),
            'INVALID_CHARGE_TARGET',
          )
        }
        if (s.prismHelpers !== undefined) {
          check(
            rules.strategy.timing &&
              def.tags.includes('prism') &&
              !s.assisting &&
              (order.kind === 'attack' || order.kind === 'bombard'),
            'INVALID_PRISM_COUNT',
          )
          const ids = s.prismHelpers
          check(
            Array.isArray(ids) && new Set(ids).size === ids.length && !ids.includes(e.id),
            'INVALID_PRISM_HELPERS',
          )
          integer(ids.length, 'support tower count', 1, rules.strategy.prismMax)
          for (const id of ids) integer(id, 'support tower', 1, state.nextEntityId - 1)
        }
        if (s.assisting !== undefined) {
          const link = s.assisting
          check(
            rules.strategy.timing &&
              def.tags.includes('prism') &&
              d.secondary &&
              link.leader !== e.id &&
              weapon.fireAt === null,
            'INVALID_PRISM_LINK',
          )
          integer(link.leader, 'leader', 1, state.nextEntityId - 1)
          integer(link.x, 'support x', 0, rules.map.width - 1)
          integer(link.y, 'support y', 0, rules.map.height - 1)
          integer(link.at, 'support release', w.tick, w.tick + def.windup + 1)
        }
        if (s.structuralBeam !== undefined) {
          integer(s.structuralBeam.start, 'structuralBeam.start', 0, w.tick)
          const victim = w.get(s.lastTarget)
          check(
            def.tags.includes('magnet') &&
              order.kind === 'attack' &&
              order.target === s.lastTarget &&
              victim &&
              building(rules.strategy!.products[victim.type]!) &&
              rules.weapons[s.structuralBeam.weapon] &&
              def.weapons.concat([d.secondary, d.eliteSecondary]).includes(s.structuralBeam.weapon),
            'INVALID_MAGNETIC_LINK',
          )
        }
        if (s.sleeping !== undefined) check(s.sleeping === true, 'INVALID_SLEEP')
        if (s.guard !== undefined) check(typeof s.guard === 'boolean', 'INVALID_GUARD')
        if (s.estimatedHp !== undefined)
          integer(s.estimatedHp, 'estimated health', -2147483648, 2147483647)
        if (s.guardAt !== undefined) integer(s.guardAt, 'guardAt', 0)
        if (s.ascendAt !== undefined) integer(s.ascendAt, 'ascendAt', 0)
        if (s.mission?.kind === 'unload')
          check(
            def.tags.includes('transport') &&
              !d.jumpjet?.balloon &&
              s.mission.target === null &&
              s.passengers.length > 0,
            'INVALID_UNLOAD',
          )
        if (s.flight) {
          const height =
            d.jumpjet?.height ?? (d.fixedWing ? rules.strategy.timing?.flightLevel : undefined)
          check(height && rules.units[e.type]!.movement === 'air', 'INVALID_FLIGHT')
          if (s.flight.departing !== undefined)
            check(s.flight.departing === true && d.jumpjet && s.factory > 0, 'INVALID_FACTORY_LAUNCH')
          if (s.flight.origin) {
            check(d.jumpjet && (d.group === 'infantry' || d.jumpjet.balloon), 'INVALID_LAUNCH')
            integer(s.flight.origin.x, 'origin.x', -128, 127)
            integer(s.flight.origin.y, 'origin.y', -128, 127)
          }
          const jet = s.flight.fighter
          if (jet) {
            check(
              d.fixedWing &&
                d.flightTurnRate &&
                def.tags.includes('airport-bound') &&
                !s.wing &&
                !s.sortie &&
                ['approach', 'outbound', 'return', 'landing'].includes(jet.phase),
              'INVALID_FIGHTER',
            )
            integer(jet.x, 'fighter.x', 0, (rules.map.width - 1) * 256)
            integer(jet.y, 'fighter.y', 0, (rules.map.height - 1) * 256)
            integer(jet.bearing, 'fighter.bearing', 0, 65535)
            integer(jet.remaining, 'fighter.remaining', 0, 128)
            integer(jet.step, 'fighter.step', -32768, 32768)
            integer(jet.check, 'fighter.check', 0, w.tick + 1000000)
            integer(jet.victim, 'fighter.victim', 0, state.nextEntityId - 1)
            if (jet.release !== undefined) integer(jet.release, 'fighter.release', 0, w.tick + 1000000)
            if (jet.returningAt !== undefined)
              integer(jet.returningAt, 'fighter.returningAt', 0, w.tick + 2)
            if (jet.entry) {
              integer(jet.entry.x, 'fighter.entry.x', 0, rules.map.width - 1)
              integer(jet.entry.y, 'fighter.entry.y', 0, rules.map.height - 1)
            }
          }
          const disc = s.flight.disc
          // Descending from a rooftop on the highest level can temporarily
          // retain both the 64-level roof and the 31-level map elevation.
          integer(s.flight.height, 'flight.height', 0, height + (d.jumpjet ? (64 + 31) * 104 : 85))
          if (disc) {
            check(d.jumpjet && typeof disc.arrived === 'boolean', 'INVALID_DISC_COURSE')
            integer(disc.target, 'disc.target', 1, state.nextEntityId - 1)
            integer(disc.bearing, 'disc.bearing', 0, 65535)
            integer(disc.remaining, 'disc.remaining', 0, 128)
            integer(disc.step, 'disc.step', -32768, 32768)
            integer(disc.x, 'disc.x', 0, (rules.map.width - 1) * 256)
            integer(disc.y, 'disc.y', 0, (rules.map.height - 1) * 256)
          }
          integer(s.flight.speed, 'flight.speed', 0, 10000000)
          integer(s.flight.launch, 'flight.launch', 0, jet ? 14 : 13)
          const course = s.flight.steering
          if (course) {
            check(d.jumpjet && [0, 2, 3, 4].includes(course.slot), 'INVALID_JET_COURSE')
            integer(course.leg, 'flight.leg', 0, 7)
            integer(course.bearing, 'flight.bearing', 0, 65535)
            integer(course.remaining, 'flight.remaining', 0, 128)
            integer(course.step, 'flight.step', -32768, 32768)
            integer(course.x, 'flight.x', -10000000, 10000000)
            integer(course.y, 'flight.y', -10000000, 10000000)
          }
        }
        if (s.leap) {
          const leap = s.leap
          integer(leap.start, 'jump start', 0, w.tick)
          integer(leap.due, 'jump landing', Math.max(w.tick, leap.start + 1))
          for (const point of [leap.from, leap.to]) {
            integer(point.x, 'jump x', -256 * rules.map.width, 256 * rules.map.width)
            integer(point.y, 'jump y', -256 * rules.map.height, 256 * rules.map.height)
          }
          check(
            state.globals.shots.some(
              (q) =>
                q.source === e.id &&
                q.due === leap.due &&
                ['bite', 'infest'].includes(rules.strategy!.weapons[q.weapon]?.effect ?? ''),
            ),
            'INVALID_LEAP',
          )
        }
        if (s.walk) {
          check(
            d.group === 'infantry' &&
              def.movement !== 'air' &&
              typeof s.walk.wait === 'boolean' &&
              [0, 2, 3, 4].includes(s.walk.slot),
            'INVALID_WALK',
          )
          const bound =
            s.mission?.kind === 'gather' && s.mission.phase === 'unloading' && def.tags.includes('worker')
              ? 576
              : 512
          integer(s.walk.x, 'walk.x', -bound, bound)
          integer(s.walk.y, 'walk.y', -bound, bound)
          if (s.walk.shift !== undefined)
            check(
              s.walk.shift === true && !s.walk.wait && s.walk.slot === s.subcell,
              'INVALID_SLOT_SHIFT',
            )
        }
        if (s.waterOrigin) {
          check(
            !!rules.strategy.timing && (def.movement === 'float' || def.movement === 'hover'),
            'BAD_WATER_ORIGIN',
          )
          integer(s.waterOrigin.x, 'prior hull x', -256, rules.map.width * 256)
          integer(s.waterOrigin.y, 'prior hull y', -256, rules.map.height * 256)
        }
        if (s.hoverThrottle !== undefined) {
          const cfg = rules.strategy.timing?.hover
          check(cfg && rules.units[e.type]!.movement === 'hover', 'INVALID_HOVER')
          integer(s.hoverThrottle, 'hoverThrottle', 0, cfg.acceleration * cfg.brake)
        }
        if (s.radialSegment !== undefined)
          integer(s.radialSegment, 'radialSegment', 0, (d.radialFireSegments ?? 0) - 1)
        if (s.flightHeading !== undefined) integer(s.flightHeading, 'flightHeading', 0, 7)
        if (s.lastTurretShot !== undefined) integer(s.lastTurretShot, 'lastTurretShot', 0, w.tick)
        if (s.deployment) {
          const art = d.deployment,
            m = s.deployment
          check(
            art && d.jumpjet && typeof m.reverse === 'boolean' && s.deployed !== m.reverse,
            'INVALID_DEPLOYMENT',
          )
          integer(m.start, 'deployment.start', 0, w.tick + 75000)
          integer(m.ready, 'deployment.ready', 0, w.tick + 90000)
          if (m.from !== undefined) integer(m.from, 'deployment.from', 0, art.frames - 1)
          check(m.ready === deploymentReady(m, art), 'INVALID_DEPLOYMENT')
        }
        if (s.turret) {
          check(d.turretRate || d.turnRate || s.bunker || (s.deployed && d.deployment), 'INVALID_TURRET')
          integer(s.turret.bearing, 'turret.bearing', 0, 65535)
          integer(s.turret.step, 'turret.step', -32768, 32767)
          integer(s.turret.until, 'turret.until', 0, w.tick + 128)
        }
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
              plan.remaining.length + (plan.active === null ? 0 : 1) <= maxPlanSteps,
            'INVALID_PLAN',
          )
          integer(plan.started, 'plan.started', 0, w.tick)
          if (plan.active !== null) validateStep(w, plan.active)
          for (const step of plan.remaining) validateStep(w, step)
        }
        if (s.sale !== undefined) {
          check(
            record(s.sale) &&
              d.sellable &&
              d.sellDelay &&
              e.owner &&
              !s.repairing &&
              s.buildUntil === undefined,
            'INVALID_SALE',
          )
          integer(s.sale.start, 'sale.start', Math.max(0, w.tick - d.sellDelay), w.tick)
          integer(s.sale.amount, 'sale.amount', 0, 1000000000)
        }
        if (s.buildUntil !== undefined) {
          check(d.buildup, 'INVALID_CONSTRUCTION')
          const duration = d.worker && w.rules.strategy?.timing?.slaveMiner?.transformDelay
          integer(s.buildUntil, 'buildUntil', w.tick, w.tick + Math.max(d.buildup, duration || 0))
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
        if (s.servicePulse !== undefined) {
          check(
            d.producers.includes('aircraft') && !!rules.strategy.timing?.flightLevel,
            'INVALID_SERVICE_PULSE',
          )
          integer(s.servicePulse, 'servicePulse', 0)
        }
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
        if (s.bow !== undefined) {
          check(
            d.group === 'naval' && d.turnRate && s.hull !== undefined && s.deckPhase !== undefined,
            'INVALID_BOW_TURN',
          )
          integer(s.bow, 'bow', 0, 7)
        }
        if (s.hover) {
          check(
            rules.units[e.type]!.movement === 'hover' && rules.strategy.timing?.hover,
            'INVALID_HOVER',
          )
          if (s.hover.prior !== undefined) integer(s.hover.prior, 'hover.prior', 0, 2000000)
          integer(s.hover.height, 'hover.height', 0, 2000000)
          integer(s.hover.velocity, 'hover.velocity', -1e11, 1e11)
          const steering = s.hover.steering
          if (steering) {
            integer(steering.bearing, 'hover.bearing', 0, 65535)
            integer(steering.step, 'hover.step', -32768, 32767)
            integer(steering.remaining, 'hover.remaining', 0, 128)
            integer(steering.leg, 'hover.leg', 0, 7)
            integer(steering.drift, 'hover.drift', -12800, 12800)
          }
        }
        if (s.repairSuppressed !== undefined)
          check(
            s.repairSuppressed === true && d.repairable && !s.repairing && rules.map.match?.autoRepair,
            'INVALID_REPAIR',
          )
        if (s.throttle !== undefined) integer(s.throttle, 'throttle', 0, 1000)
        if (s.driveTurn) {
          const { from, to, second } = s.driveTurn
          integer(from, 'start heading', 0, 7)
          integer(to, 'end heading', 0, 7)
          check(
            d.driveSteps === 163 &&
              (Math.abs(from - to) === 1 || Math.abs(from - to) === 7) &&
              typeof second === 'boolean',
            'INVALID_TRACK_TURN',
          )
        }
        if (s.driveCarry !== undefined) integer(s.driveCarry, 'driveCarry', -64, DIAGONAL * 100 + CELL)
        if (s.mission?.kind === 'gather' && s.mission.phase !== undefined)
          check(
            s.mission.returning
              ? s.mission.phase === 'unloading' ||
                  s.mission.phase === 'docking' ||
                  (s.mission.phase === 'finishing' && !s.mission.target && s.cargo > 0)
              : s.mission.phase === 'loading',
            'BAD_HARVEST_PHASE',
          )
        if (s.mission?.kind === 'gather' && s.mission.digAt !== undefined) {
          check(
            def.tags.includes('worker') && !!s.mission.target && !s.mission.returning,
            'INVALID_MINE_REQUEST',
          )
          integer(s.mission.digAt, 'harvest request', 0)
        }
        if (s.mission?.kind === 'gather' && s.mission.deployAt !== undefined) {
          check(!!d.worker && !building(d) && !s.mission.returning, 'INVALID_MINE_DEPLOY')
          integer(s.mission.deployAt, 'deployAt', 0)
        }
        if (s.mission?.kind === 'gather' && s.mission.depot !== undefined)
          integer(s.mission.depot, 'gather.depot', 1)
        if (s.mission?.kind === 'kit') {
          const target = integer(s.mission.target, 'kit target', 1, state.nextEntityId - 1)
          check(!!d.kit && target !== e.id, 'INVALID_KIT')
          if (s.mission.fireAt !== undefined) integer(s.mission.fireAt, 'kit firing tick', 0)
        }
        if (s.mission?.kind === 'enter') {
          const { step, enterAt, waitingFor } = s.mission
          if (waitingFor !== undefined) {
            integer(waitingFor, 'door occupant', 1)
            check(e.id !== waitingFor && enterAt === undefined, 'INVALID_ENTRY_QUEUE')
          }
          if (enterAt !== undefined) integer(enterAt, 'entry tick', 0)
          if (step) {
            check(
              enterAt !== undefined && (d.group === 'infantry' || d.group === 'vehicle'),
              'INVALID_ENTRY',
            )
            integer(step.start, 'entry start', 0, enterAt - 1)
            integer(step.x, 'entry x', -1, 1)
            integer(step.y, 'entry y', -1, 1)
          }
        }
        if (s.mission?.kind === 'escort') {
          const target = integer(s.mission.target, 'escort.target', 1)
          check(def.speed && target !== e.id && w.get(target), 'INVALID_ESCORT')
        }
        if (s.oreTarget) validatePoint(w, s.oreTarget)
        if (s.mineExiting !== undefined)
          check(
            def.tags.includes('worker') && s.factory > 0 && s.mineExiting === true && !!s.walk,
            'INVALID_MINE_EXIT',
          )
        if (s.mineRestUntil !== undefined) {
          check(def.tags.includes('worker') && s.factory > 0, 'INVALID_SLAVE_REST')
          integer(s.mineRestUntil, 'worker return', 0)
        }
        if (s.minePackingAt !== undefined) {
          check(!!d.worker && building(d), 'INVALID_MINE_PACKING')
          integer(s.minePackingAt, 'minePackingAt', 0)
        }
        if (s.crewCount !== undefined) integer(s.crewCount, 'crewCount', 0, d.workers)
        if (s.fear) {
          const f = s.fear
          check(d.group === 'infantry' && !d.fearless && !!rules.strategy.timing, 'BAD_FEAR')
          integer(f.until, 'fear expiry', 0, w.tick + 300)
          for (const v of [f.down, f.up])
            if (v !== undefined) {
              check(!!d.crawls && !d.fraidyCat, 'INVALID_PRONE')
              integer(v, 'stance start', 0, w.tick)
            }
          check(f.down === undefined || f.up === undefined, 'CONFLICTING_STANCES')
          if (f.away) {
            check(!!d.fraidyCat, 'BAD_PANIC')
            integer(f.away.x, 'panic x', -1, 1)
            integer(f.away.y, 'panic y', -1, 1)
          }
        }
        if (s.healedAt !== undefined) integer(s.healedAt, 'heal tick', 0, w.tick)
        if (s.announced !== undefined)
          check(s.announced === true && def.tags.includes('superweapon'), 'INVALID_ANNOUNCEMENT')
        if (s.droppingUntil !== undefined)
          integer(s.droppingUntil, 'landing', 0, w.tick + descentTicks(rules.strategy.timing))
        if (s.designation) {
          check(!!d.strikeTeam?.aircraft, 'BAD_DESIGNATION')
          integer(s.designation.target, 'designation.target', 1, state.nextEntityId - 1)
          if (s.designation.start !== undefined)
            integer(s.designation.start, 'designation.start', 0, s.designation.finished ?? w.tick)
          if (s.designation.finished !== undefined)
            integer(s.designation.finished, 'designation.finished', 0, w.tick)
        }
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
          const course = s.sortie.course
          if (course) {
            check(
              s.flight && d.fixedWing && d.flightTurnRate && rules.strategy.timing?.flightLevel,
              'BAD_FLIGHT',
            )
            if (course.entry) {
              check(!!s.sortie.caller, 'BAD_STRIKE')
              validatePoint(w, course.entry)
            }
            integer(course.x, 'flyby.x', -127, rules.map.width * 256 - 128)
            integer(course.y, 'flyby.y', -127, rules.map.height * 256 - 128)
            integer(course.bearing, 'flyby.bearing', 0, 65535)
            integer(course.step, 'flyby.step', -32768, 32767)
            integer(course.remaining, 'flyby.turn', 0, 128)
            integer(course.launch, 'flyby.launch', 0, w.tick)
            integer(
              course.check,
              'flyby.check',
              course.launch,
              s.sortie.caller ? w.tick + 1000000 : w.tick + 16,
            )
            if (s.sortie.caller) {
              check(
                !course.cargo &&
                  !course.photographed &&
                  ['approach', 'return'].includes(course.phase) &&
                  (course.phase === 'return') === !!s.sortie.returning,
                'BAD_STRIKE',
              )
            } else if (course.cargo) {
              const cargo = course.cargo
              check(
                def.tags.includes('drop-plane') &&
                  rules.strategy.products[cargo.type]?.group === 'infantry' &&
                  ['approach', 'drop', 'return'].includes(course.phase) &&
                  !course.photographed,
                'BAD_DROP',
              )
              integer(cargo.initial, 'cargo.initial', 1, 32)
              integer(cargo.count, 'cargo.count', 0, cargo.initial)
              integer(cargo.passes, 'cargo.passes', 0, 5)
            } else
              check(
                def.tags.includes('recon-plane') &&
                  ['approach', 'flyby'].includes(course.phase) &&
                  (course.photographed === undefined || course.photographed === true),
                'BAD_RECON',
              )
          } else if (!s.sortie.caller)
            check(def.movement === 'air' && def.tags.includes('recon-plane'), 'BAD_SORTIE')
        }
        if (s.replacements) {
          check(!!d.worker && s.replacements.length <= d.workers, 'INVALID_WORKFORCE')
          for (const due of s.replacements) integer(due, 'replacement', 0)
        }
        if (s.neutral) check(['special', 'neutral', 'civilian'].includes(s.neutral), 'BAD_NEUTRAL')
        if (s.infected?.culling !== undefined) check(s.infected.culling === true, 'INVALID_CULLING')
        if (s.infected?.suppressedUntil !== undefined)
          integer(s.infected.suppressedUntil, 'parasite suppression', 0)
        if (s.infected?.readyAt !== undefined) integer(s.infected.readyAt, 'parasite readyAt')
        if (s.infected?.interval !== undefined)
          integer(s.infected.interval, 'infection interval', 1, 1000000)
        if (s.retaliation) integer(s.retaliation, 'retaliation', 1, state.nextEntityId - 1)
        if (s.mission?.kind === 'exit') {
          validatePoint(w, s.mission.target)
          if (s.mission.rally) validatePoint(w, s.mission.rally)
          check(s.factory > 0, 'INVALID_EXIT')
        }
        integer(s.cargo, 'load', 0, d.storage)
        if (s.gemCargo !== undefined) {
          integer(s.gemCargo, 'gem cargo', 1, s.cargo)
          check(
            (rules.strategy!.depositUnitsPerLoad ?? 1) === 1 &&
              s.cargoValue >= s.gemCargo * rules.strategy!.gemValue,
            'INVALID_CARGO',
          )
        }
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
            if (bay.rearming !== undefined) check(bay.rearming === true && !bay.plane, 'INVALID_REARM')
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
          const course = s.wing.course
          if (course) {
            check(s.flight && d.fixedWing && d.flightTurnRate, 'INVALID_DECK_COURSE')
            integer(course.x, 'deck.x', 0, (rules.map.width - 1) * 256)
            integer(course.y, 'deck.y', 0, (rules.map.height - 1) * 256)
            integer(course.bearing, 'deck.bearing', 0, 65535)
            integer(course.remaining, 'deck.turn', 0, 128)
            integer(course.step, 'deck.step', -32768, 32767)
            integer(course.launch, 'deck.launch', 0, w.tick)
            integer(course.approach, 'deck.approach', course.launch + 2, course.launch + 902)
            integer(course.throttle, 'deck.throttle', 0, 10000)
            if (course.rally !== undefined)
              integer(course.rally, 'deck.rally', course.launch, w.tick + 3610)
            check(!!course.aim, 'INVALID_WING_AIM')
            integer(course.aim.bearing, 'deck.aim.bearing', 0, 65535)
            integer(course.aim.remaining, 'deck.aim.turn', 0, 128)
            integer(course.aim.step, 'deck.aim.step', -32768, 32767)
            if (course.check !== undefined)
              check(course.check === true && course.release === undefined, 'INVALID_WING_CHECK')
            integer(course.assess, 'deck.assess', 0, w.tick + 4550)
            if (course.release !== undefined) integer(course.release, 'deck.release', 0, w.tick + 2)
            if (course.overrun !== undefined) integer(course.overrun, 'deck.overrun', 0)
            if (course.exit || course.lastAim) {
              const edge = rules.map.match?.flightEdge
              check(
                !!edge &&
                  !!course.exit &&
                  !!course.lastAim &&
                  course.overrun !== undefined &&
                  s.wing.returning,
                'INVALID_WING_EXIT',
              )
              const offset =
                integer(course.exit.x, 'deck.exit.x', edge.x, edge.x + edge.length - 1) - edge.x
              check(course.exit.y === edge.y - offset, 'INVALID_WING_EXIT')
              integer(course.lastAim.x, 'deck.target.x', 0, rules.map.width - 1)
              integer(course.lastAim.y, 'deck.target.y', 0, rules.map.height - 1)
            }
            if (course.down !== undefined)
              check(course.down === true && s.wing.returning, 'INVALID_LANDING')
          }
          check(
            def.movement === 'air' && (!ship || ship.parts.service?.hangar?.[slot]?.plane === e.id),
            'INVALID_WING',
          )
        }
        if (s.commissioned !== undefined)
          check(s.commissioned === true && d.needsEngineer, 'INVALID_SITE_OPERATOR')
        if (s.erasers) {
          const sources = new Set<string>()
          check(Array.isArray(s.erasers) && s.erasers.length > 0, 'INVALID_ERASERS')
          integer(s.erase, 'temporal.remaining', 1, def.hp * 10)
          for (const beam of s.erasers) {
            const id = integer(beam.source, 'temporal.source', 1, state.nextEntityId - 1)
            if (beam.seat !== undefined) integer(beam.seat, 'temporal.seat', 0)
            const emitter = id + '/' + (beam.seat ?? -1)
            check(
              !sources.has(emitter) &&
                id !== e.id &&
                rules.strategy.weapons[identifier(beam.weapon)]?.effect === 'erase',
              'INVALID_ERASER',
            )
            sources.add(emitter)
          }
        }
        integer(s.ammo, 'ammo', 0, d.ammo)
        integer(s.charge, 'charge', 0, d.charge)
        integer(s.xp, 'experience')
        if (s.c4) {
          integer(s.c4.due, 'C4 timer')
          integer(s.c4.source, 'source', 1, state.nextEntityId - 1)
          check(
            !!rules.weapons[identifier(s.c4.weapon)] && state.players.includes(s.c4.owner),
            'INVALID_CHARGE',
          )
        }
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
        if (s.demolitionReadyAt !== undefined) integer(s.demolitionReadyAt, 'demolition cooldown', 0)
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
          if (a.gun) {
            check(def.tags.includes('open') && !building(d), 'INVALID_PASSENGER')
            if (a.gun.scanAt !== undefined) integer(a.gun.scanAt, 'seat scanAt')
            if (a.gun.captive !== undefined) {
              const target = integer(a.gun.captive, 'seat captive', 1, state.nextEntityId - 1)
              check(
                e.parts.control.links.includes(target) &&
                  rules.units[a.type]!.weapons.some((id) => rules.weapons[id]!.mode === 'control'),
                'INVALID_CONTROL_CAPACITY',
              )
            }
            integer(a.gun.readyAt, 'seat readyAt')
            if (a.gun.fireAt !== null) integer(a.gun.fireAt, 'seat fireAt', 0)
            integer(a.gun.lastTarget, 'seat target', 0, state.nextEntityId - 1)
            integer(a.gun.burst, 'seat burst', 0)
            integer(a.gun.heat, 'seat heat', 0, rules.units[a.type]!.thresholds.at(-1) ?? 0)
          }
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
        if (beam || missile || e.parts.service?.mineRestUntil !== undefined) continue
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
          rules.strategy?.timing?.slaveMiner &&
          d?.group === 'infantry' &&
          e.parts.service?.factory &&
          def.tags.includes('worker') &&
          !p.under
        ) {
          const host = w.get(e.parts.service.factory)
          const box = host && rules.strategy.products[host.type]!
          if (host && box?.worker === e.type && building(box) && mineDoor(host.parts.position, box, p)) {
            const slots = mineDoors.get(key) ?? new Set<number>()
            const slot = e.parts.service.subcell
            check([2, 3, 4].includes(slot) && !slots.has(slot), 'OCCUPIED_MINE_DOOR ' + key)
            slots.add(slot)
            mineDoors.set(key, slots)
            continue
          }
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
              infantryDoor(box) &&
              at.x >= origin.x &&
              at.y >= origin.y &&
              at.x < origin.x + box.width &&
              at.y < origin.y + box.height
            )
              continue
          }
        }
        if (def.movement === 'air' && airborneBalloon(rules, e)) continue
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
      const driver = def.tags.includes('tankbunker') && e.parts.service?.passengers[0]
      const gunUnit = driver ? rules.units[driver.type]! : def
      integer(weapon.heat, 'heat', 0, heatLimit(gunUnit, !!rules.strategy?.timing))
      if (weapon.spool) {
        const spin = weapon.spool
        check(
          rules.strategy?.timing && gunUnit.thresholds.length > 0 && typeof spin.active === 'boolean',
          'INVALID_SPOOL',
        )
        integer(spin.stage, 'weapon stage', 0, gunUnit.thresholds.length - 1)
        integer(spin.at, 'weapon stage frame', 0, w.tick)
        integer(
          spin.next,
          'weapon stage check',
          spin.at + 1,
          spin.at + Math.max(2, (rules.strategy.timing.guardAARate ?? 14) + 2),
        )
      }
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
      if (control.warped !== undefined)
        check(controller !== null && control.warped === true, 'INVALID_CONTROL_WARP')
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
        const aboard = new Set(
          e.parts.service?.passengers.flatMap((a) => (a.gun?.captive ? [a.gun.captive] : [])),
        )
        check(
          (aboard.size === links.length && links.every((id) => aboard.has(id))) ||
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
              canCharge(rules, e, target) ||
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
      if (shot.pursuit) {
        const p = shot.pursuit
        const guide = rules.strategy?.weapons[shot.weapon]?.guidance
        if (p.level) {
          check(guide?.level === true && !shot.air, 'INVALID_TORPEDO')
          integer(
            p.level.speed,
            'torpedo speed',
            1,
            Math.max(1, Math.floor(rules.weapons[shot.weapon]!.speed / 100)),
          )
          integer(p.level.phase, 'torpedo phase', 0, 14)
          integer(p.level.progress, 'torpedo progress', -2e12, 2e12)
        }
        if (p.air) {
          check(
            shot.air && !p.level && !guide?.level && typeof p.air.direct === 'boolean',
            'INVALID_AIR_GUIDANCE',
          )
          integer(p.air.phase, 'air phase', 0, 14)
          integer(p.air.horizontal, 'missile horizontal component', -1e13, 1e13)
          integer(p.air.vertical, 'missile vertical component', -1e13, 1e13)
        }
        check((p.level || p.air) && shot.target && guide, 'INVALID_PURSUIT')
        integer(p.yaw, 'pursuit.yaw', 0, 65535)
        integer(p.age, 'pursuit.age', 0, 512)
        integer(p.closest, 'pursuit.closest', 0, 0x7fffffff)
        if (p.velocity)
          for (const axis of ['x', 'y', 'z'] as const)
            integer(p.velocity[axis], 'projectile velocity', -100000, 100000)
        for (const point of [p, p.fuse]) {
          integer(point.x, 'pursuit.x', -262144, rules.map.width * 256 + 262144)
          integer(point.y, 'pursuit.y', -262144, rules.map.height * 256 + 262144)
          integer(point.z, 'pursuit.height', -262144, 327680)
        }
      }
      if (shot.blast) {
        const meta = rules.strategy?.weapons[shot.weapon]
        check(
          meta?.vertical ||
            meta?.guidance ||
            meta?.flakScatter ||
            meta?.missile ||
            meta?.arcing ||
            shot.deathExplosion,
          'INVALID_BLAST',
        )
        integer(shot.blast.x, 'blast.x', -8192, rules.map.width * 256 + 8192)
        integer(shot.blast.y, 'blast.y', -8192, rules.map.height * 256 + 8192)
        integer(shot.blast.z, 'blast.z', -8192, 65536)
      }
      if (shot.wave) {
        check(rules.strategy?.weapons[shot.weapon]?.ambient, 'INVALID_WAVE')
        validatePoint(w, shot.wave.from)
        integer(shot.wave.age, 'wave.age', 0, 21)
      }
      if (shot.fragment !== undefined) check(shot.fragment === true && rules.strategy, 'BAD_FRAGMENT')
      if (shot.seat !== undefined) integer(shot.seat, 'projectile.seat', 0)
      if (shot.target !== undefined) integer(shot.target, 'target', 1, state.nextEntityId - 1)
      if (shot.intended !== undefined) integer(shot.intended, 'intended', 1, state.nextEntityId - 1)
      if (shot.special !== undefined)
        check(['storm', 'control', 'strike', 'mutate'].includes(shot.special), 'INVALID_SPECIAL_SHOT')
      if (shot.planeWreck !== undefined)
        check(
          shot.planeWreck === true && shot.deathExplosion && shot.blast && shot.deathDamage !== undefined,
          'INVALID_PLANE_WRECK',
        )
      if (shot.deathDamage !== undefined) {
        check(shot.deathExplosion && rules.strategy?.timing, 'INVALID_DEATH_DAMAGE')
        integer(shot.deathDamage, 'death damage', 0, 100000000)
      }
      if (shot.prismCount !== undefined)
        integer(shot.prismCount, 'prism support', 1, rules.strategy?.prismMax ?? 0)
      if (shot.bunkerDamage !== undefined) integer(shot.bunkerDamage, 'bunker damage', 0, 1000)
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
