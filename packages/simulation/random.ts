import { identifier, integer } from '../contracts/data.js'

export const RANDOM_ALGORITHM = 'fnv1a-xorshift32-nonzero-v1'

export interface RandomState {
  seed: number
  streams: Record<string, number>
}

// FNV-1a over the ASCII domain name isolates consumers. xorshift32 state
// consists of one unsigned word per stream. Zero is not a legal stream state.
function initial(seed: number, domain: string): number {
  let hash = (2166136261 ^ seed) >>> 0
  for (let i = 0; i < domain.length; i++) hash = Math.imul(hash ^ domain.charCodeAt(i), 16777619) >>> 0
  return hash || 1
}
export class Random {
  constructor(private readonly state: RandomState) {
    integer(state.seed, 'seed', 0, 0xffffffff)
    for (const [k, v] of Object.entries(state.streams)) integer(v, identifier(k), 1, 0xffffffff)
  }
  word(domain: string): number {
    identifier(domain, 'random domain')
    let x = this.state.streams[domain] ?? initial(this.state.seed, domain)
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return (this.state.streams[domain] = x >>> 0)
  }
  below(domain: string, exclusive: number): number {
    integer(exclusive, 'exclusive', 1, 0xffffffff)
    // The generator cycles through 1..2^32-1. Accept an exact multiple
    // of the requested range, including the upper endpoint.
    const limit = Math.floor(0xffffffff / exclusive) * exclusive
    let word = this.word(domain)
    while (word > limit) word = this.word(domain)
    return word % exclusive
  }
}
