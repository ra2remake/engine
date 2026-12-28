import { compile } from '../packages/content/index.js'
import type { Pack } from '../packages/content/index.js'
import type { BatchSource, CommittedBatch, FrameResult } from '../packages/contracts/protocol.js'
import { check } from '../packages/contracts/data.js'
import { Session } from '../packages/session/index.js'
import { sameData } from '../packages/output/index.js'
import { Simulation, setupHash } from '../packages/simulation/index.js'
import { parseRules } from '../modules/tactics/definitions.js'
import { tacticsSetup } from '../modules/tactics/index.js'
import { createObserver } from '../modules/tactics/observation.js'
import type { Row, Info, Signal, Chart } from '../modules/tactics/observation.js'
import type { Tactics } from '../modules/tactics/model.js'
import type { Snapshot } from '../packages/simulation/world.js'
import { ReplayInput } from '../packages/input/replay.js'

export type Match = Session<Tactics, Row, Info, Signal> & { chart(player: number): Chart }
export type Tape = ReturnType<Match['finishRecording']>

export { readAddons } from './mods.js'

// Only the built-in projector produces these two fixed record layouts.
// A new sibling field must be handled before the comparator will compile.
// Orders, statuses and combat effects have many variants. Keep comparing
// their entire contents, with the identity shortcut for frozen values.
type Complete<T, K extends keyof T> = Exclude<keyof T, K> extends never ? T : never
type ObservedRow = Complete<
  Row,
  'id' | 'owner' | 'type' | 'hp' | 'maxHp' | 'x' | 'y' | 'under' | 'neutral' | 'combat' | 'own'
>
type PrivateRow = Complete<
  NonNullable<Row['own']>,
  'order' | 'stage' | 'heat' | 'readyAt' | 'fireAt' | 'controllers' | 'status'
>
function sameRow(a: ObservedRow, b: Row) {
  if (a === b) return true
  if (
    a.id !== b.id ||
    a.type !== b.type ||
    a.owner !== b.owner ||
    a.hp !== b.hp ||
    a.maxHp !== b.maxHp ||
    a.x !== b.x ||
    a.y !== b.y ||
    a.under !== b.under ||
    a.neutral !== b.neutral ||
    !sameData(a.combat, b.combat)
  )
    return false
  const x: PrivateRow | undefined = a.own,
    y = b.own
  if (x === y) return true
  return (
    !!x &&
    !!y &&
    x.stage === y.stage &&
    x.heat === y.heat &&
    x.readyAt === y.readyAt &&
    x.fireAt === y.fireAt &&
    x.controllers === y.controllers &&
    sameData(x.order, y.order) &&
    sameData(x.status, y.status)
  )
}

export function scenario(packs: readonly Pack[], mapId: string, keepOrder = false) {
  const compiled = compile(packs, mapId, parseRules, keepOrder)
  const setup = tacticsSetup(compiled)
  // Play a film with the exact system versions which produced it.
  // A save resumes on the current systems after its old identity is verified.
  let current: string | undefined
  let archives: Map<string, typeof setup> | undefined
  function archived(at: Snapshot<Tactics>) {
    if (at.simulationHash === (current ??= setupHash(setup))) return
    if (!archives) {
      const beforeWalls = tacticsSetup(compiled, undefined, false, false, true)
      const beforeTraffic = tacticsSetup(compiled, undefined, false, true)
      const beforeNavalAim = tacticsSetup(compiled, undefined, true)
      archives = new Map([
        [setupHash(beforeWalls), beforeWalls],
        [setupHash(beforeTraffic), beforeTraffic],
        [setupHash(beforeNavalAim), beforeNavalAim],
      ])
    }
    return archives.get(at.simulationHash)
  }
  function create(
    initial: Snapshot<Tactics> | number,
    source?: BatchSource,
    pending?: CommittedBatch,
    systems = setup,
  ): Match {
    const observer = createObserver(compiled.rules)
    // Several seats can see the very same combat data each tick.
    // Compare only exact pairs of public rows within this publication.
    const results = new Map<Row, { before: Row; equal: boolean }>()
    let comparedAt: number | undefined
    function samePublishedRow(before: Row, after: Row) {
      if (before.own || after.own || before.combat === after.combat) return sameRow(before, after)
      const prior = results.get(after)
      if (prior?.before === before) return prior.equal
      const equal = sameRow(before, after)
      results.set(after, { before, equal })
      return equal
    }
    const { simulation, read } = Simulation.withReader(
      systems,
      typeof initial === 'number' ? { seed: initial, players: compiled.rules.map.players } : initial,
      (s, player: number, frame?: FrameResult, mode?: 'overview' | 'inspect' | 'chart') =>
        mode === 'chart'
          ? observer.chart(s, player)
          : observer(s, player, frame, mode === 'overview', mode === 'inspect'),
    )
    const session = new Session<Tactics, Row, Info, Signal>(
      simulation,
      {
        sameRow: samePublishedRow,
        detached(player, frame, overview, inspect) {
          if (comparedAt !== frame?.tick) {
            results.clear()
            comparedAt = frame?.tick
          }
          const projection = read(player, frame, overview ? 'overview' : inspect ? 'inspect' : undefined)
          check('view' in projection, 'INVALID_PROJECTION')
          return projection
        },
      },
      source,
      pending,
    )
    return Object.assign(session, {
      chart(player: number) {
        const chart = read(player, undefined, 'chart')
        check('info' in chart, 'INVALID_CHART')
        return chart
      },
    })
  }
  const playback = (at: Snapshot<Tactics>, source: BatchSource) =>
    create(at, source, undefined, archived(at) ?? setup)
  return {
    compiled,
    upgradeSave: (at: Snapshot<Tactics>) => (archived(at) ? { ...at, simulationHash: current! } : at),
    start: (seed = 42) => create(seed),
    restore: (at: Snapshot<Tactics>, pending: CommittedBatch) => create(at, undefined, pending),
    playback,
    replay: (tape: Tape) =>
      playback(
        tape.start,
        new ReplayInput(tape.start.state.nextTick, tape.endTickExclusive, tape.batches),
      ),
  }
}
