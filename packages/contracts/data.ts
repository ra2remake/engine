import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

export type Scalar = string | number | boolean | null
export type Json = Scalar | Json[] | { [key: string]: Json }
export type Fields = { [key: string]: Json }
export type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T

export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}
export function integer(value: unknown, label: string, low = 0, high = Number.MAX_SAFE_INTEGER): number {
  check(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= low && value <= high,
    'INVALID_INTEGER ' + label,
  )
  return value
}
export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
}
export function identifier(value: unknown, label = 'id'): string {
  check(
    typeof value === 'string' &&
      /^[a-z][a-z0-9_.:-]{0,95}$/.test(value) &&
      !Object.hasOwn(Object.prototype, value) &&
      value !== 'prototype',
    'INVALID_ID ' + label,
  )
  return value
}
export function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
const utf8 = new TextEncoder()
export function compareKeys(a: string, b: string): number {
  if (!/[^\x00-\x7F]/.test(a + b)) return compare(a, b)
  const left = utf8.encode(a),
    right = utf8.encode(b)
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const diff = left[i]! - right[i]!
    if (diff) return diff
  }
  return left.length - right.length
}

// Hash only the portable data model. In particular, JSON.stringify alone silently
// converts NaN, drops undefined fields and loses holes or keys of Maps.
export function canonical(value: unknown): string {
  return serialize(value)
}

// The envelope embeds the same snapshot whose digest it records. Reuse
// that validated encoding only within this call, never across mutations.
// Callers supply data, never a fragment of pre-encoded JSON.
export function canonicalEnvelope(part: object, wrap: (hash: string) => unknown) {
  const text = canonical(part)
  return serialize(wrap(digestBytes(utf8.encode(text))), { part, text })
}

function serialize(value: unknown, snapshot?: { part: object; text: string }): string {
  const seen = new Set<object>()
  // Entity components often share a layout. Reuse key ordering and escaped
  // prefixes only within this encoding. Verify the complete key list on
  // every hit; descriptors and values are always checked on the new object.
  interface Layout {
    keys: string[]
    sorted: string[]
    prefixes: string[]
  }
  // The same first field occurs in many differently sized components.
  // Separate them by key count without building a composite string.
  const layouts: Map<string, Layout>[] = []
  let entries = 0
  function layout(keys: string[]) {
    const first = keys[0]!
    const old = layouts[keys.length]?.get(first)
    if (old && keys.every((k, i) => k === old.keys[i])) return old
    const sorted = keys.slice()
    if (keys.every((k) => !/[^\x00-\x7F]/.test(k))) sorted.sort()
    else sorted.sort(compareKeys)
    const prefixes = sorted.map((k, i) => {
      check(
        k !== '__proto__' && k !== 'prototype' && k !== 'constructor' && !/[\uD800-\uDFFF]/u.test(k),
        'UNSAFE_KEY',
      )
      return (i ? ',' : '') + JSON.stringify(k) + ':'
    })
    const result = { keys, sorted, prefixes }
    if (keys.length <= 128 && entries < 256) {
      if (!old) entries++
      const bucket = (layouts[keys.length] ??= new Map())
      bucket.set(first, result)
    }
    return result
  }
  function field(o: object, key: string): unknown {
    const item = Object.getOwnPropertyDescriptor(o, key)
    check(item?.enumerable && Object.hasOwn(item, 'value'), 'ACCESSOR_OR_HIDDEN_STATE')
    return item.value
  }
  function encode(v: unknown): string {
    if (v === null) return 'null'
    if (typeof v === 'boolean') return v ? 'true' : 'false'
    if (typeof v === 'string') return JSON.stringify(v)
    if (typeof v === 'number') {
      check(Number.isSafeInteger(v), 'NON_INTEGER_STATE')
      return String(v)
    }
    check(typeof v === 'object' && !seen.has(v), 'INVALID_OR_CYCLIC_STATE')
    if (snapshot && v === snapshot.part) return snapshot.text
    check(Object.getOwnPropertySymbols(v).length === 0, 'SYMBOL_KEY')
    seen.add(v)
    let result: string
    if (Array.isArray(v)) {
      check(Object.getOwnPropertyNames(v).length === v.length + 1, 'SPARSE_OR_DECORATED_ARRAY')
      const items: string[] = []
      for (let i = 0; i < v.length; i++) items.push(encode(field(v, String(i))))
      result = '[' + items.join(',') + ']'
    } else {
      check(record(v), 'EXPECTED_PLAIN_OBJECT')
      const keys = Object.keys(v)
      check(Object.getOwnPropertyNames(v).length === keys.length, 'HIDDEN_STATE')
      result = '{'
      if (keys.length) {
        const { sorted, prefixes } = layout(keys)
        for (let i = 0; i < sorted.length; i++) result += prefixes[i]! + encode(field(v, sorted[i]!))
      }
      result += '}'
    }
    seen.delete(v)
    return result
  }
  return encode(value)
}
export function digestBytes(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes))
}
export function digest(value: unknown): string {
  return digestBytes(utf8.encode(canonical(value)))
}
export function freeze<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    // Preserve own enumerable properties, including any named array keys.
    for (const child of Object.values(value)) {
      if (child !== null && typeof child === 'object') freeze(child)
    }
    Object.freeze(value)
  }
  return value as DeepReadonly<T>
}

export interface Ordered {
  readonly id: string
  readonly after?: readonly string[]
  readonly priority?: number
}

// Among ready nodes only, user preference precedes the stable identifier.
export function orderByDependencies<T extends Ordered>(nodes: readonly T[]): T[] {
  const pending = new Map<string, T>()
  for (const node of nodes) {
    identifier(node.id)
    if (node.priority !== undefined) integer(node.priority, 'priority', -1000000, 1000000)
    check(!pending.has(node.id), 'DUPLICATE_ID ' + node.id)
    pending.set(node.id, node)
  }
  for (const node of nodes)
    for (const dep of node.after ?? [])
      check(pending.has(dep), 'DEPENDENCY_MISSING ' + node.id + ' -> ' + dep)
  const result: T[] = []
  while (pending.size) {
    const ready = [...pending.values()].filter((n) => (n.after ?? []).every((d) => !pending.has(d)))
    ready.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0) || compare(a.id, b.id))
    const next = ready[0]
    if (!next) {
      const chain: string[] = []
      let id = [...pending.keys()].sort(compare)[0]!
      while (!chain.includes(id)) {
        chain.push(id)
        id = pending.get(id)!.after!.find((d) => pending.has(d))!
      }
      throw Error('DEPENDENCY_CYCLE ' + [...chain, id].join(' -> '))
    }
    result.push(next)
    pending.delete(next.id)
  }
  return result
}
