import { canonical, check, freeze, integer } from '../contracts/data.js'
import { compareCommands, sealCommand, MAX_BATCH_COMMANDS } from '../contracts/commands.js'
import type {
  BatchSource,
  Command,
  CommittedBatch,
  InputPort,
  InputResult,
  PlayerIntent,
} from '../contracts/protocol.js'

const noCommands: readonly Command[] = Object.freeze([])
export interface LocalInput extends InputPort {
  submitMany(intents: readonly PlayerIntent[]): void
}
// The trusted queue is owned by the session. Players get only a closure with
// their assigned identity and never get to choose their own sequence numbers.
export class LocalQueue implements BatchSource {
  readonly #pending = new Map<number, Map<number, Command>>()
  readonly #issued = new Map<number, number>()
  readonly #confirmed = new Map<number, number>()
  #nextTick: number
  #size = 0

  constructor(
    players: readonly number[],
    nextTick = 0,
    lastSequence: Readonly<Record<number, number>> = {},
  ) {
    this.#nextTick = integer(nextTick, 'nextTick')
    for (const id of players) {
      integer(id, 'player', 1)
      check(!this.#issued.has(id), 'DUPLICATE_PLAYER')
      this.#issued.set(id, integer(lastSequence[id] ?? 0, 'sequence'))
      this.#confirmed.set(id, lastSequence[id] ?? 0)
    }
  }

  bind(playerId: number): LocalInput {
    check(this.#issued.has(playerId), 'UNKNOWN_PLAYER')
    const command = (intent: PlayerIntent, sequence: number): Command => ({
      playerId,
      sequence,
      tick: this.#nextTick,
      type: intent.type,
      payload: intent.payload,
    })
    return Object.freeze({
      submit: (intent: PlayerIntent) => {
        const sequence = this.#issued.get(playerId)! + 1
        this.receive(command(intent, sequence))
        return sequence
      },
      submitMany: (intents: readonly PlayerIntent[]) => {
        // Check capacity and validate every payload before reserving a single
        // sequence number. receive() recognizes these exact sealed copies.
        check(this.#size + intents.length <= MAX_BATCH_COMMANDS, 'BATCH_LIMIT')
        const first = this.#issued.get(playerId)! + 1
        const batch = Array.from(intents, (intent, i) => sealCommand(command(intent, first + i)))
        for (const item of batch) this.receive(item)
      },
    })
  }

  receive(input: Command): boolean {
    const command = sealCommand(input)
    const { playerId, tick, sequence } = command
    check(this.#issued.has(playerId), 'UNKNOWN_PLAYER')
    check(tick === this.#nextTick, 'WRONG_TICK')
    check(sequence > this.#confirmed.get(playerId)!, 'STALE_SEQUENCE')
    let commands = this.#pending.get(playerId)
    if (!commands) this.#pending.set(playerId, (commands = new Map()))
    const previous = commands.get(sequence)
    if (previous) {
      check(canonical(previous) === canonical(command), 'SEQUENCE_CONFLICT')
      return false
    }
    check(this.#size < MAX_BATCH_COMMANDS, 'BATCH_LIMIT')
    commands.set(sequence, command)
    this.#size++
    this.#issued.set(playerId, Math.max(this.#issued.get(playerId)!, sequence))
    return true
  }

  read(tick: number): InputResult {
    check(tick === this.#nextTick, 'WRONG_TICK')
    if (!this.#size) return { kind: 'ready', batch: Object.freeze({ tick, commands: noCommands }) }
    const commands = [...this.#pending.values()].flatMap((m) => [...m.values()]).sort(compareCommands)
    return { kind: 'ready', batch: freeze({ tick, commands }) }
  }

  committed(batch: CommittedBatch): void {
    check(batch.tick === this.#nextTick, 'WRONG_TICK')
    for (const c of batch.commands) this.#confirmed.set(c.playerId, c.sequence)
    this.#pending.clear()
    this.#size = 0
    this.#nextTick++
  }
}
