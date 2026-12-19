import { check, compareKeys, digest, digestBytes, freeze } from '../contracts/data.js'
import type { Fields } from '../contracts/data.js'
import { compile, lockPackage, validateLock, validatePack } from './index.js'
import type { ContentLock, Pack } from './index.js'

export interface SourceFile {
  path: string
  bytes: Uint8Array
}
export type Source = Uint8Array | readonly SourceFile[]

function relativePath(path: string) {
  check(typeof path === 'string' && !/[:\x00-\x1f\uD800-\uDFFF]/u.test(path), 'BAD_SOURCE_PATH')
  const value = path.replaceAll('\\', '/').normalize('NFC')
  check(
    value.split('/').every((s) => s && s !== '.' && s !== '..'),
    'BAD_SOURCE_PATH ' + path,
  )
  return value
}

// File identity excludes the installation location. A directory binds paths
// *inside* it, lengths and raw bytes. It never depends on host enumeration order.
export function fingerprint(source: Source): string {
  if (source instanceof Uint8Array) return digestBytes(source)
  check(source.length, 'EMPTY_SOURCE')
  const seen = new Set<string>()
  const manifest = source.map((f) => {
    const path = relativePath(f.path)
    check(!seen.has(path), 'DUPLICATE_PATH ' + path)
    seen.add(path)
    return [path, f.bytes.byteLength, digestBytes(f.bytes)] as const
  })
  manifest.sort(([a], [b]) => compareKeys(a, b))
  return digest(manifest)
}

export function fromSource<T extends Source>(source: T, adapt: (input: T) => Pack): Pack {
  const sourceDigest = fingerprint(source)
  const pack = adapt(source)
  validatePack(pack)
  return { ...pack, sourceDigest }
}

// The host supplies installed and cached packages. Nothing in a save can
// instruct this resolver to read a path, download content or execute code.
export class ContentLibrary {
  readonly #items = new Map<string, Map<string, Pack>>()
  add(pack: Pack) {
    validatePack(pack)
    check(!pack.viewOnly, 'VIEW_NOT_LOCKED')
    const key = lockPackage(pack)
    let versions = this.#items.get(pack.id)
    if (!versions) this.#items.set(pack.id, (versions = new Map()))
    const copy = structuredClone(pack)
    freeze(copy)
    versions.set(key.digest, copy)
    return key
  }
  select(lock: ContentLock) {
    const missing: string[] = []
    const packs: Pack[] = []
    for (const expected of lock.packages) {
      const versions = this.#items.get(expected.id)
      const pack = versions?.get(expected.digest)
      if (!pack || pack.version !== expected.version) {
        const problem = versions ? 'MOD_DIGEST_MISMATCH' : 'MOD_MISSING'
        const hint = 'Install ' + expected.id + '@' + expected.version + ' SHA256 ' + expected.digest
        missing.push(
          problem + ' ' + hint + (versions ? ' found ' + [...versions.keys()].sort().join(',') : ''),
        )
      } else packs.push(pack)
    }
    check(!missing.length, missing.join('\n'))
    return packs
  }
  restore<R extends object>(
    lock: ContentLock,
    parse: (tables: Fields, mapId: string) => R,
    skins: readonly Pack[] = [],
  ) {
    check(
      skins.every((s) => s.viewOnly),
      'EXPECTED_VIEW_PACKAGE',
    )
    const result = compile([...this.select(lock), ...skins], lock.map.id, parse)
    const { presentationChanged } = validateLock(lock, result.lock)
    return { result, presentationChanged }
  }
}
