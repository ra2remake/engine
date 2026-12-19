import { compile } from '../packages/content/index.js'
import type { Pack } from '../packages/content/index.js'
import type { BatchSource, CommittedBatch } from '../packages/contracts/protocol.js'
import { Session } from '../packages/session/index.js'
import { Simulation } from '../packages/simulation/index.js'
import { parseRules } from '../modules/tactics/definitions.js'
import { tacticsSetup } from '../modules/tactics/index.js'
import { createObserver } from '../modules/tactics/observation.js'
import type { Row, Info, Signal } from '../modules/tactics/observation.js'
import type { Tactics } from '../modules/tactics/model.js'
import type { Snapshot } from '../packages/simulation/world.js'
import { ReplayInput } from '../packages/input/replay.js'

export type Match = Session<Tactics, Row, Info, Signal>
export type Tape = ReturnType<Match['finishRecording']>

export { readAddons } from './mods.js'

export function scenario(packs: readonly Pack[], mapId: string, keepOrder = false) {
  const compiled = compile(packs, mapId, parseRules, keepOrder)
  const setup = tacticsSetup(compiled)
  function create(
    initial: Snapshot<Tactics> | number,
    source?: BatchSource,
    pending?: CommittedBatch,
  ): Match {
    const { simulation, read } = Simulation.withReader(
      setup,
      typeof initial === 'number' ? { seed: initial, players: compiled.rules.map.players } : initial,
      createObserver(compiled.rules),
    )
    return new Session(simulation, { detached: read }, source, pending)
  }
  return {
    compiled,
    start: (seed = 42) => create(seed),
    restore: (at: Snapshot<Tactics>, pending: CommittedBatch) => create(at, undefined, pending),
    playback: (at: Snapshot<Tactics>, source: BatchSource) => create(at, source),
    replay: (tape: Tape) =>
      create(tape.start, new ReplayInput(tape.start.state.nextTick, tape.endTickExclusive, tape.batches)),
  }
}
