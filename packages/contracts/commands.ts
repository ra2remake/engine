import { canonical, check, freeze, identifier, integer, record } from './data.js'
import type { Command } from './protocol.js'

export const MAX_BATCH_COMMANDS = 4096

export function compareCommands(a: Command, b: Command): number {
  return a.tick - b.tick || a.playerId - b.playerId || a.sequence - b.sequence
}

const encoder = new TextEncoder()
const maxBytes = 65536

export function validateCommand(c: Command): void {
  check(record(c), 'INVALID_COMMAND')
  integer(c.tick, 'tick')
  integer(c.playerId, 'playerId', 1)
  integer(c.sequence, 'sequence', 1)
  identifier(c.type, 'command type')
  check(record(c.payload), 'INVALID_PAYLOAD')
  const scalar = (x: unknown) =>
    x === null || typeof x === 'string' || typeof x === 'boolean' || Number.isSafeInteger(x)
  for (const item of Object.values(c.payload)) {
    check(scalar(item) || (Array.isArray(item) && item.every(scalar)), 'INVALID_PAYLOAD_VALUE')
  }
  const wire = canonical(c)
  // UTF-8 uses at most three bytes per UTF-16 code unit.
  check(wire.length * 3 <= maxBytes || encoder.encode(wire).length <= maxBytes, 'COMMAND_TOO_LARGE')
}

// This module alone can mark a copy as immutable and shape-checked. A
// caller's own frozen object is never trusted. Tick, ownership, ordering
// and sequence still have to be checked against the current simulation.
const sealed = new WeakSet<Command>()
export function sealCommand(input: Command): Command {
  if (sealed.has(input)) return input
  validateCommand(input)
  const result = freeze(structuredClone(input))
  sealed.add(result)
  return result
}
