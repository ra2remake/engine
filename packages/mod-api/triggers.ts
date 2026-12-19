import { canonical, check, compare, digest, identifier, record } from '../contracts/data.js'
import type { EventFields, SimEvent } from '../contracts/protocol.js'

// Only data is serialized. Implementation callbacks belong to the trusted
// mechanism set selected before compilation, never inside a map or save.
export interface Clause {
  type: string
  args: EventFields
}
type Args = Readonly<EventFields>
type Parser<C> = (raw: Record<string, unknown>, context: C, event: string) => EventFields
export interface TriggerExtension<C, W> {
  id: string
  version: string
  events?: Record<string, { parse: Parser<C>; matches: (args: Args, event: SimEvent) => boolean }>
  conditions?: Record<string, { parse: Parser<C>; test: (w: W, args: Args, e: SimEvent) => boolean }>
  actions?: Record<
    string,
    {
      parse: Parser<C>
      capture?: (args: Args, e: SimEvent) => EventFields
      run: (w: W, args: Args) => void
    }
  >
}
type Group = 'events' | 'conditions' | 'actions'
export function triggerRegistry<C, W>(modules: readonly TriggerExtension<C, W>[]) {
  type Extension = TriggerExtension<C, W>
  const events: NonNullable<Extension['events']> = {}
  const conditions: NonNullable<Extension['conditions']> = {}
  const actions: NonNullable<Extension['actions']> = {}
  const table = { events, conditions, actions }
  const ids = new Set<string>()
  const manifest = [...modules]
    .sort((a, b) => compare(a.id, b.id))
    .map((mod) => {
      check(!ids.has(identifier(mod.id)), 'DUPLICATE_TRIGGER_MODULE ' + mod.id)
      ids.add(mod.id)
      const keys: string[] = []
      for (const group of ['events', 'conditions', 'actions'] as const) {
        for (const name of Object.keys(mod[group] ?? {}).sort(compare)) {
          identifier(name)
          check(!Object.hasOwn(table[group], name), 'DUPLICATE_TRIGGER_HANDLER ' + group + '/' + name)
          Object.assign(table[group], { [name]: Object.freeze({ ...mod[group]![name] }) })
          keys.push(group + '/' + name)
        }
      }
      return { id: mod.id, version: mod.version, keys }
    })

  function parse(group: Group, input: unknown, context: C, event = ''): Clause {
    check(record(input), 'BAD_TRIGGER ' + group)
    const type = identifier(input.type)
    const handler = table[group][type]
    check(handler, 'UNKNOWN_' + group.slice(0, -1).toUpperCase() + ' ' + type)
    const args = handler.parse(input, context, event)
    canonical(args)
    return { type, args }
  }
  return Object.freeze({
    fingerprint: digest(manifest),
    parse,
    matches: (c: Clause, e: SimEvent) => e.type === c.type && events[c.type]!.matches(c.args, e),
    test: (w: W, c: Clause, e: SimEvent) => conditions[c.type]!.test(w, c.args, e),
    capture(c: Clause, e: SimEvent) {
      const capture = actions[c.type]!.capture
      return capture ? capture(c.args, e) : { ...c.args }
    },
    handlers: Object.freeze(
      Object.fromEntries(Object.entries(actions).map(([name, a]) => [name, a.run])),
    ),
  })
}
