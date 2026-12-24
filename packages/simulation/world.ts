import { check, freeze, identifier, integer } from '../contracts/data.js'
import type { DeepReadonly, Ordered } from '../contracts/data.js'
import type { Command, EventFields, Outcome, SimEvent } from '../contracts/protocol.js'
import { Random } from './random.js'
import type { RandomState } from './random.js'

// A schema is provided by the selected mechanisms, never by a hard-coded game.
export interface Schema {
  rules: object
  parts: object
  globals: object
}
export interface Entity<S extends Schema> {
  readonly id: number
  readonly type: string
  owner: number
  parts: S['parts']
}
export interface Scheduled {
  readonly id: number
  readonly due: number
  readonly type: string
  readonly data: Readonly<EventFields>
}
export interface WorldState<S extends Schema> {
  nextTick: number
  nextEntityId: number
  nextEventId: number
  nextActionId: number
  sequence: Record<number, number>
  players: number[]
  random: RandomState
  entities: Entity<S>[]
  pending: Scheduled[]
  globals: S['globals']
  outcome: Outcome | null
}
export interface Snapshot<S extends Schema> {
  protocol: 1
  simulationHash: string
  state: WorldState<S>
}
export type Limits = { events: number; scheduled: number; actionsPerTick: number }
export interface System<S extends Schema> extends Ordered {
  readonly version: string
  readonly commands?: Readonly<Record<string, (world: World<S>, command: Command) => string | null>>
  readonly actions?: Readonly<Record<string, (world: World<S>, action: Scheduled) => void>>
  readonly update?: (world: World<S>) => void
  readonly validate?: (world: World<S>) => void
}
export interface Setup<S extends Schema> {
  readonly rules: S['rules']
  readonly systems: readonly System<S>[]
  readonly limits?: Limits
  readonly initialize: (world: World<S>) => void
  readonly globals: () => S['globals']
  readonly contentHash: string
}
export class World<S extends Schema> {
  readonly random: Random
  readonly events: SimEvent[] = []
  readonly #byId = new Map<number, Entity<S>>()
  #dirty = false
  #roster: readonly Entity<S>[] | undefined
  constructor(
    readonly state: WorldState<S>,
    readonly rules: DeepReadonly<S['rules']>,
    readonly limits: Readonly<Limits>,
  ) {
    this.random = new Random(state.random)
    let last = 0
    for (const entity of state.entities) {
      integer(entity.id, 'entity.id', last + 1, state.nextEntityId - 1)
      identifier(entity.type, 'entity.type')
      check(entity.owner === 0 || state.players.includes(entity.owner), 'INVALID_OWNER')
      last = entity.id
      this.#byId.set(entity.id, entity)
    }
  }
  get tick() {
    return this.state.nextTick
  }
  get globals() {
    return this.state.globals
  }
  get(id: number) {
    return this.#byId.get(id)
  }
  // Stable membership in entity order for scans which cannot spawn or
  // remove. Components remain live. A membership change starts a new list
  // without changing an earlier scan (e.g. a spatial index).
  roster(): readonly Entity<S>[] {
    return (this.#roster ??= this.#dirty
      ? this.state.entities.filter((e) => this.#byId.has(e.id))
      : this.state.entities.slice())
  }
  // During a roster scan one actor may remove another. The caller takes
  // each member from this roster, so only recheck it after a change.
  remains(roster: readonly Entity<S>[], member: Entity<S>): boolean {
    return this.#roster === roster || this.#byId.get(member.id) === member
  }
  // Each invocation sees fixed membership. Entities removed while iterating are
  // skipped and entities spawned by a callback join the next query.
  *entities(): IterableIterator<Entity<S>> {
    const ids = this.state.entities
    const count = ids.length
    for (let i = 0; i < count; i++) {
      const e = ids[i]!
      if ((!this.#dirty && ids === this.state.entities) || this.#byId.has(e.id)) yield e
    }
  }
  spawn(type: string, owner: number, parts: S['parts']): Entity<S> {
    identifier(type, 'entity.type')
    check(owner === 0 || this.state.players.includes(owner), 'INVALID_OWNER')
    const e = {
      id: integer(this.state.nextEntityId++, 'nextEntityId', 1, Number.MAX_SAFE_INTEGER - 1),
      type,
      owner,
      parts,
    }
    this.state.entities.push(e)
    this.#byId.set(e.id, e)
    this.#roster = undefined
    return e
  }
  remove(id: number): boolean {
    const removed = this.#byId.delete(id)
    if (removed) this.#roster = undefined
    this.#dirty ||= removed
    return removed
  }
  flush() {
    if (this.#dirty) {
      this.state.entities = this.state.entities.filter((e) => this.#byId.has(e.id))
      this.#dirty = false
    }
  }
  emit(type: string, data: EventFields = {}, witnesses?: readonly number[]): void {
    check(this.events.length < this.limits.events, 'EVENT_BUDGET_EXCEEDED')
    const id = this.state.nextEventId++
    this.events.push(
      freeze({
        type: identifier(type),
        data: { ...data },
        id,
        tick: this.tick,
        ...(witnesses ? { witnesses: [...witnesses] } : {}),
      }),
    )
  }
  schedule(delay: number, type: string, data: EventFields = {}): void {
    integer(delay, 'delay', 1)
    check(this.state.pending.length < this.limits.scheduled, 'QUEUE_LIMIT')
    this.state.pending.push({
      id: this.state.nextActionId++,
      due: integer(this.tick + delay, 'due'),
      type: identifier(type),
      data: { ...data },
    })
  }
}
