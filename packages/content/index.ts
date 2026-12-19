import {
  canonical,
  check,
  digest,
  freeze,
  identifier,
  integer,
  orderByDependencies,
  record,
} from '../contracts/data.js'
import type { Fields, Json } from '../contracts/data.js'

export type Patch = {
  path: readonly string[]
  replaces?: string | readonly string[]
} & (
  | { op: 'add' | 'replace' | 'append'; value: Json }
  | { op: 'remove' }
  | { op: 'merge'; value: Fields }
  | { op: 'increment'; value: number }
  | { op: 'multiply'; numerator: number; denominator: number }
)

export interface Pack {
  id: string
  version: string
  requires?: Record<string, string>
  loadAfter?: string[]
  conflicts?: string[]
  priority?: number
  sourceDigest?: string
  definitions?: Record<string, Fields>
  patches?: Patch[]
  presentation?: Fields
  viewOnly?: boolean
}

export interface LockedPackage {
  id: string
  version: string
  digest: string
}
export interface ContentLock {
  compiler: 1
  map: { id: string; digest: string }
  packages: LockedPackage[]
  simulationHash: string
  presentationHash: string
}
export interface Change {
  source: string
  op: Patch['op']
  path: string[]
  before: Json | null
  after: Json | null
}
export interface Compilation<R> {
  rules: R
  presentation: Readonly<Fields>
  lock: ContentLock
  changes: Change[]
  explain(path: string[]): Change[]
}

// A logical MOD can contain data, a companion presentation, or just a skin.
// Only the first component can contribute to the simulation lock.
export function splitLayers(pack: Pack): Pack[] {
  validatePack(pack)
  if (!pack.presentation || pack.viewOnly) return [pack]
  const { presentation, ...data } = pack
  const view: Pack = {
    id: identifier(data.id + ':view'),
    version: data.version,
    viewOnly: true,
    requires: { [data.id]: data.version },
    presentation,
  }
  return [data, view]
}

function version(value: string) {
  check(typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value), 'EXPECTED_EXACT_VERSION ' + value)
}
// JSON callers enter through the same validation path as typed packs.
export function validatePack(pack: Pack) {
  check(record(pack), 'INVALID_PACK')
  identifier(pack.id, 'pack.id')
  version(pack.version)
  for (const key of Object.keys(pack))
    check(
      [
        'id',
        'version',
        'requires',
        'loadAfter',
        'conflicts',
        'priority',
        'definitions',
        'patches',
        'presentation',
        'viewOnly',
        'sourceDigest',
      ].includes(key),
      'UNKNOWN_PACK_FIELD ' + pack.id + '/' + key,
    )
  if (pack.sourceDigest !== undefined)
    check(
      typeof pack.sourceDigest === 'string' && /^[0-9a-f]{64}$/.test(pack.sourceDigest),
      'BAD_SOURCE_DIGEST',
    )
  if (pack.viewOnly !== undefined) check(typeof pack.viewOnly === 'boolean', 'INVALID_VIEW_FLAG')
  if (pack.viewOnly) check(!pack.definitions && !pack.patches, 'VIEW_PACKAGE_HAS_RULES ' + pack.id)
  if (pack.requires !== undefined) {
    check(record(pack.requires), 'INVALID_DEPENDENCIES ' + pack.id)
    for (const [id, v] of Object.entries(pack.requires)) {
      identifier(id)
      version(v)
    }
  }
  for (const ids of [pack.loadAfter, pack.conflicts])
    if (ids !== undefined) {
      check(Array.isArray(ids), 'INVALID_RELATION ' + pack.id)
      for (const id of ids) identifier(id)
    }
  if (pack.definitions !== undefined) check(record(pack.definitions), 'INVALID_DEFINITIONS ' + pack.id)
  if (pack.presentation !== undefined) check(record(pack.presentation), 'INVALID_PRESENTATION ' + pack.id)
  if (pack.patches !== undefined) check(Array.isArray(pack.patches), 'INVALID_PATCHES ' + pack.id)
}
export function orderPacks(packs: readonly Pack[], keepOrder = false) {
  for (const pack of packs) validatePack(pack)
  const versions = new Map(packs.map((p) => [p.id, p]))
  const nodes = packs.map((pack) => {
    const { id, priority = 0 } = pack
    version(pack.version)
    for (const [dep, required] of Object.entries(pack.requires ?? {})) {
      const found = versions.get(dep)
      check(found, 'DEPENDENCY_MISSING ' + id + ' -> ' + dep)
      check(
        found.version === required,
        'VERSION_CONFLICT ' + id + ' -> ' + dep + ' expected ' + required + ' got ' + found.version,
      )
    }
    for (const dep of pack.conflicts ?? []) check(!versions.has(dep), 'CONFLICT ' + id + ' -> ' + dep)
    const after = [
      ...new Set([
        ...Object.keys(pack.requires ?? {}),
        ...(pack.loadAfter ?? []).filter((dep) => versions.has(dep)),
      ]),
    ]
    if (!pack.viewOnly)
      for (const dep of after) check(!versions.get(dep)?.viewOnly, 'SIM_DEPENDS_ON_VIEW ' + id)
    return { id, priority, after, pack }
  })
  const sorted = orderByDependencies(nodes)
  if (!keepOrder) return sorted.map((n) => n.pack)
  // A hand-edited load order is a contract. Validate it rather than silently
  // sorting the list again. Priority remains a hint for automatic plans only.
  const seen = new Set<string>()
  for (const { id, after } of nodes) {
    for (const dep of after) check(seen.has(dep), 'DEPENDENCY_ORDER ' + id + ' -> ' + dep)
    seen.add(id)
  }
  return nodes.map((n) => n.pack)
}
function samePrefix(a: readonly string[], b: readonly string[]) {
  return a.every((key, i) => key === b[i])
}
function merge(
  target: Fields,
  source: Fields,
  path: readonly string[],
  write: (path: readonly string[]) => void,
) {
  for (const [k, v] of Object.entries(source)) {
    check(!Object.hasOwn(Object.prototype, k) && k !== 'prototype', 'BAD_PATCH_PATH')
    const before = target[k],
      child = [...path, k]
    check(!Array.isArray(v) && !Array.isArray(before), 'ARRAY_REQUIRES_EXPLICIT_PATCH ' + child.join('/'))
    if (record(v)) {
      if (!record(before)) {
        write(child)
        target[k] = {}
      }
      merge(target[k] as Fields, v as Fields, child, write)
    } else {
      write(child)
      target[k] = v
    }
  }
}
class TableBuilder {
  tables: Fields = {}
  changes: Change[] = []
  // Keep the most recent replacement at each path. Replacing an entire
  // subtree invalidates all earlier writes below it, while a leaf update
  // must still honour a prior replacement of its parent.
  private overrides: { source: string; path: readonly string[] }[] = []
  private replace(source: string, path: readonly string[], replaces: Patch['replaces']) {
    const permitted = new Set(typeof replaces === 'string' ? [replaces] : replaces)
    const parent = this.overrides.findLast((c) => samePrefix(c.path, path))
    const affected = this.overrides.filter((c) => samePrefix(path, c.path))
    if (parent) affected.push(parent)
    for (const other of affected)
      check(
        other.source === source || permitted.has(other.source) || permitted.has('*'),
        'UNDECLARED_OVERRIDE ' + other.source + ' ' + other.path.join('/'),
      )
    this.overrides = this.overrides.filter((c) => !samePrefix(path, c.path))
    this.overrides.push({ source, path })
  }
  apply(source: string, patch: Patch) {
    check(record(patch), 'INVALID_PATCH')
    const { path, op } = patch
    if (patch.replaces !== undefined) {
      check(typeof patch.replaces === 'string' || Array.isArray(patch.replaces), 'INVALID_REPLACES')
      for (const name of typeof patch.replaces === 'string' ? [patch.replaces] : patch.replaces)
        if (name !== '*') identifier(name)
    }
    if (op === 'add' || op === 'replace' || op === 'append')
      check(Object.hasOwn(patch, 'value'), 'MISSING_VALUE')
    check(
      Array.isArray(path) &&
        path.length >= 2 &&
        path.every(
          (k) =>
            typeof k === 'string' &&
            k.length > 0 &&
            !Object.hasOwn(Object.prototype, k) &&
            k !== 'prototype',
        ),
      'BAD_PATCH_PATH',
    )
    const [table] = path
    if (!Object.hasOwn(this.tables, table!)) this.tables[table!] = {}
    let parent = this.tables
    for (const k of path.slice(0, -1)) {
      const value: Json | undefined = parent[k]
      check(record(value), 'MISSING_OBJECT ' + k)
      parent = value as Fields
    }
    const key = path.at(-1)!
    const before = structuredClone(parent[key] ?? null)
    const exists = Object.hasOwn(parent, key)
    check(op === 'add' ? !exists : exists, op === 'add' ? 'DUPLICATE_DEFINITION' : 'MISSING_TARGET')
    if (
      op === 'replace' ||
      op === 'remove' ||
      (op === 'add' && this.overrides.some((c) => samePrefix(c.path, path)))
    )
      this.replace(source, path, patch.replaces)
    const value = parent[key]
    switch (patch.op) {
      case 'add':
      case 'replace':
        parent[key] = structuredClone(patch.value)
        break
      case 'remove':
        delete parent[key]
        break
      case 'merge':
        check(record(value) && record(patch.value), 'EXPECTED_OBJECT')
        merge(value as Fields, patch.value, path, (child) => this.replace(source, child, patch.replaces))
        break
      case 'append':
        check(Array.isArray(value), 'EXPECTED_ARRAY')
        value.push(structuredClone(patch.value))
        break
      case 'increment':
        check(typeof value === 'number' && Number.isSafeInteger(patch.value), 'EXPECTED_NUMBER')
        parent[key] = integer(value + patch.value, key, Number.MIN_SAFE_INTEGER)
        break
      case 'multiply': {
        check(typeof value === 'number', 'EXPECTED_NUMBER')
        const n = integer(patch.numerator, 'numerator', Number.MIN_SAFE_INTEGER)
        const d = integer(patch.denominator, 'denominator', 1)
        // Explicit truncation toward zero, including negative modifiers.
        parent[key] = integer(
          Number((BigInt(value) * BigInt(n)) / BigInt(d)),
          key,
          Number.MIN_SAFE_INTEGER,
        )
        break
      }
      default:
        throw Error('UNKNOWN_PATCH')
    }
    const change = { source, path: [...path], op, before, after: structuredClone(parent[key] ?? null) }
    this.changes.push(change)
  }
}

export function lockPackage(pack: Pack): LockedPackage {
  const { presentation: _, ...sim } = pack
  return { id: pack.id, version: pack.version, digest: digest(sim) }
}

// The importer needs dimensions and faction choices before selecting a map.
export function compose(sources: readonly Pack[], keepOrder = false) {
  canonical(sources)
  const packs = orderPacks(structuredClone(sources), keepOrder)
  const builder = new TableBuilder(),
    presentation: Fields = {}
  const packages: LockedPackage[] = []
  for (const p of packs) {
    for (const [id, v] of Object.entries(p.presentation ?? {})) {
      check(id !== '__proto__' && id !== 'constructor' && id !== 'prototype', 'INVALID_PRESENTATION_KEY')
      const before = presentation[id]
      presentation[id] = record(before) && record(v) ? { ...before, ...v } : v
    }
    if (p.viewOnly) continue
    packages.push(lockPackage(p))
    const definitions: Patch[] = []
    for (const [table, rows] of Object.entries(p.definitions ?? {})) {
      identifier(table)
      check(record(rows), 'INVALID_TABLE ' + p.id + '/' + table)
      for (const [id, value] of Object.entries(rows))
        definitions.push({ op: 'add', path: [table, identifier(id)], value })
    }
    for (const [index, patch] of [...definitions, ...(p.patches ?? [])].entries()) {
      try {
        builder.apply(p.id, patch)
      } catch (error) {
        const path = Array.isArray(patch?.path) ? patch.path.join('/') : '?'
        throw Error(p.id + ' #' + index + ' ' + path + ' ' + String(error))
      }
    }
  }
  return {
    tables: builder.tables as Record<string, Fields>,
    changes: builder.changes,
    packages,
    presentation,
  }
}

// The schema adapter owns all game-specific validation. Input files are treated
// as data only; there is no eval, dynamic code import or implicit file lookup.
export function compile<R extends object>(
  sources: readonly Pack[],
  mapId: string,
  parse: (tables: Fields, mapId: string) => R,
  keepOrder = false,
): Compilation<R> {
  identifier(mapId, 'mapId')
  const { tables, changes, packages, presentation } = compose(sources, keepOrder)
  const maps = tables.maps
  check(record(maps) && Object.hasOwn(maps, mapId), 'MAP_MISSING ' + mapId)
  const map = { id: mapId, digest: digest(maps[mapId]) }
  let rules: R
  try {
    rules = parse(tables, mapId)
  } catch (error) {
    const refs = changes.filter((c) => String(error).includes(c.path[1]!))
    const owners = [...new Set(refs.map((c) => c.source + '/' + c.path.slice(0, 2).join('/')))]
    throw Error('CONTENT_INVALID [' + owners.join(',') + '] ' + String(error))
  }
  const simulationHash = digest({ compiler: 1, packages, map, rules })
  const lock: ContentLock = {
    compiler: 1,
    map,
    packages,
    simulationHash,
    presentationHash: digest(presentation),
  }
  freeze(rules)
  freeze(lock)
  freeze(changes)
  freeze(presentation)
  return {
    rules,
    presentation,
    lock,
    changes,
    explain(path) {
      return changes.filter((c) => samePrefix(c.path, path) || samePrefix(path, c.path))
    },
  }
}

export function validateLock(
  expected: ContentLock,
  current: ContentLock,
): { presentationChanged: boolean } {
  check(expected.compiler === current.compiler, 'COMPILER_INCOMPATIBLE')
  check(
    expected.map.id === current.map.id && expected.map.digest === current.map.digest,
    'MAP_DIGEST_MISMATCH ' + expected.map.id,
  )
  const errors: string[] = []
  for (const [i, item] of expected.packages.entries()) {
    const match = current.packages.find((p) => p.id === item.id)
    if (!match) errors.push('MOD_MISSING ' + item.id)
    else if (match.version !== item.version || match.digest !== item.digest)
      errors.push('MOD_DIGEST_MISMATCH ' + item.id + ' ' + item.digest + ' != ' + match.digest)
    else if (current.packages[i]?.id !== item.id) errors.push('MOD_ORDER ' + item.id)
  }
  check(!errors.length, errors.join('\n'))
  check(
    expected.simulationHash === current.simulationHash &&
      expected.packages.length === current.packages.length,
    'SIMULATION_INCOMPATIBLE',
  )
  return { presentationChanged: expected.presentationHash !== current.presentationHash }
}
