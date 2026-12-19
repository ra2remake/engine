import { canonical, compare, digest, record } from '../contracts/data.js'
import type { Schema, Snapshot } from './world.js'

export interface Difference {
  path: string
  expected: string
  actual: string
}
const summary = (value: unknown) => (value === undefined ? '<missing>' : canonical(value).slice(0, 192))
// Use this offline or on the authoritative host only. Returning a global hash
// or an unfiltered field difference to a player would bypass observation rules.
export function firstDifference(a: unknown, b: unknown, path = '$'): Difference | null {
  if (Object.is(a, b)) return null
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const mismatch = firstDifference(a[i], b[i], path + '[' + i + ']')
      if (mismatch) return mismatch
    }
    return null
  }
  if (record(a) && record(b)) {
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort(compare)) {
      const mismatch = firstDifference(a[key], b[key], path + '.' + key)
      if (mismatch) return mismatch
    }
    return null
  }
  return { path, expected: summary(a), actual: summary(b) }
}

export function fingerprints<S extends Schema>(snapshot: Snapshot<S>) {
  const { entities, globals, random, pending, ...other } = snapshot.state
  return {
    definition: snapshot.simulationHash,
    clockAndIds: digest(other),
    random: digest(random),
    scheduled: digest(pending),
    systems: Object.fromEntries(Object.entries(globals).map(([k, v]) => [k, digest(v)])),
    entities: Object.fromEntries(entities.map((e) => [e.id, digest(e)])),
  }
}
