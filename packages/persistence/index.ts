import { canonical, canonicalEnvelope, check, digestBytes, integer, record } from '../contracts/data.js'

export type FileKind = 'save' | 'replay'
export const MAX_FILE_BYTES = 64 * 1024 * 1024
const encoder = new TextEncoder()
const headerLimit = 512

// File I/O belongs to the host. The digest covers the exact UTF-8 payload.
// This detects damaged local files, it is not a signature or an anti-cheat mechanism.
export function packFile(kind: FileKind, data: unknown): string {
  return wrapFile(kind, canonical({ kind, data }))
}
export function packSnapshot(kind: FileKind, data: { snapshot: object }) {
  return wrapFile(
    kind,
    canonicalEnvelope(data.snapshot, (startHash) => ({ kind, data: { ...data, startHash } })),
  )
}
function wrapFile(kind: FileKind, body: string) {
  const bytes = encoder.encode(body)
  const header = JSON.stringify({
    magic: 'RTS-LAB',
    version: 1,
    kind,
    bytes: bytes.length,
    sha256: digestBytes(bytes),
  })
  check(bytes.length + header.length + 1 <= MAX_FILE_BYTES, 'FILE_TOO_LARGE')
  return header + '\n' + body
}
export function unpackFile(file: string): { kind: FileKind; data: unknown } {
  check(file.length <= MAX_FILE_BYTES, 'FILE_TOO_LARGE')
  const offset = file.slice(0, headerLimit).indexOf('\n')
  check(offset > 0, 'INVALID_HEADER')
  const header: unknown = JSON.parse(file.slice(0, offset))
  check(record(header) && header.magic === 'RTS-LAB', 'INVALID_HEADER')
  check(header.version === 1, 'FILE_VERSION_UNSUPPORTED')
  check(header.kind === 'save' || header.kind === 'replay', 'UNKNOWN_FILE_TYPE')
  const len = integer(header.bytes, 'bytes', 1, MAX_FILE_BYTES - offset - 1)
  const body = file.slice(offset + 1),
    bytes = encoder.encode(body)
  check(bytes.length === len, 'FILE_LENGTH_MISMATCH')
  check(digestBytes(bytes) === header.sha256, 'FILE_CHECKSUM_MISMATCH')
  const payload: unknown = JSON.parse(body)
  check(
    record(payload) && payload.kind === header.kind && canonical(payload) === body,
    'INVALID_FILE_BODY',
  )
  return { kind: header.kind, data: payload.data }
}
