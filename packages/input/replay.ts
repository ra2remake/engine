import { check, integer } from '../contracts/data.js'
import type { InputResult, BatchSource, CommittedBatch } from '../contracts/protocol.js'

// Sealed batches only. This adapter deliberately knows nothing about units,
// snapshots, real time, the filesystem or the state of a live controller.
export interface SparseStream {
  // Empty spans are explicit. A truncated list cannot become a different valid finish.
  runs: { empty: number; batch: CommittedBatch }[]
  tail: number
}
export function sparseStream(
  first: number,
  end: number,
  batches: readonly CommittedBatch[],
): SparseStream {
  let cursor = first
  const runs = batches.map((batch) => {
    const empty = integer(batch.tick - cursor, 'empty')
    cursor = batch.tick + 1
    return { empty, batch }
  })
  return { runs, tail: integer(end - cursor, 'tail') }
}
export class ReplayInput implements BatchSource {
  readonly #batches = new Map<number, CommittedBatch>()
  constructor(
    private readonly first: number,
    private readonly end: number,
    batches: readonly CommittedBatch[] | SparseStream,
  ) {
    integer(first, 'first')
    integer(end, 'end', first)
    if ('runs' in batches) {
      check(Array.isArray(batches.runs), 'INVALID_REPLAY_RUNS')
      let cursor = first
      for (const { empty, batch } of batches.runs) {
        cursor += integer(empty, 'empty', 0, end - cursor)
        check(
          batch &&
            batch.tick === cursor &&
            cursor < end &&
            Array.isArray(batch.commands) &&
            batch.commands.length,
          'INVALID_REPLAY_TICK',
        )
        this.#batches.set(cursor++, structuredClone(batch))
      }
      check(cursor + integer(batches.tail, 'tail') === end, 'TRUNCATED_INPUT')
      return
    }
    check(end - first === batches.length, 'TRUNCATED_INPUT')
    // Validate every seal before dropping empty frames from the private
    // index. Do not retain references to caller-owned arrays or commands.
    for (const [index, batch] of batches.entries()) {
      check(batch && batch.tick === first + index, 'INVALID_REPLAY_TICK')
      if (!Array.isArray(batch.commands) || batch.commands.length)
        this.#batches.set(batch.tick, structuredClone(batch))
    }
  }
  read(tick: number): InputResult {
    integer(tick, 'tick', this.first, this.end)
    if (tick === this.end) return { kind: 'end', endTickExclusive: this.end }
    const stored = this.#batches.get(tick)
    return { kind: 'ready', batch: stored ? structuredClone(stored) : { tick, commands: [] } }
  }
}
