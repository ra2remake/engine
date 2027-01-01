// One bit per tile, with an overflow set for off-map anchors and the
// separate under-bridge plane. Iteration enumerates cells, not placement
// order. Keep Set for callers that depend on insertion order.
export class CellMask {
  readonly preferLookup = true
  private count: number

  static empty(cells: number) {
    return new CellMask(new Uint32Array(Math.ceil(cells / 32)), undefined, 0)
  }
  constructor(
    private readonly words: Uint32Array,
    private extra?: Set<number>,
    count?: number,
  ) {
    // Public callers can pass an already populated placement mask.
    this.count = count ?? 0
    if (count === undefined) for (const _ of this) this.count++
  }
  get size() {
    return this.count
  }
  private packed(k: number) {
    return Number.isInteger(k) && k >= 0 && k < 32 * this.words.length
  }
  has(k: number) {
    if (!this.packed(k)) return !!this.extra?.has(k)
    return !!(this.words[k >>> 5]! & (1 << (k & 31)))
  }
  add(k: number) {
    if (!this.packed(k)) {
      if (!this.extra?.has(k)) {
        ;(this.extra ??= new Set()).add(k)
        this.count++
      }
      return
    }
    const i = k >>> 5,
      bit = 1 << (k & 31)
    if (!(this.words[i]! & bit)) {
      this.words[i]! |= bit
      this.count++
    }
  }
  delete(k: number) {
    if (!this.packed(k)) {
      if (!this.extra?.delete(k)) return false
    } else {
      const i = k >>> 5,
        bit = 1 << (k & 31)
      if (!(this.words[i]! & bit)) return false
      this.words[i]! &= ~bit
    }
    this.count--
    return true
  }
  *[Symbol.iterator]() {
    for (let i = 0; i < this.words.length; i++) {
      let bits = this.words[i]!
      while (bits) {
        yield 32 * i + 31 - Math.clz32(bits & -bits)
        bits &= bits - 1
      }
    }
    if (this.extra) yield* this.extra
  }
  // The path grid has one sentinel on each edge. Shift a word at
  // a time without carrying reservations over to the following row.
  padded(width: number, height: number) {
    const stride = width + 2
    const result = new Uint32Array(Math.ceil((stride * (height + 2)) / 32))
    for (let y = 0; y < height; y++) {
      const end = (y + 1) * width
      const padding = stride + 1 + 2 * y
      for (let k = y * width; k < end; ) {
        const shift = k & 31
        const n = Math.min(end - k, 32 - shift)
        const bits = (this.words[k >>> 5]! >>> shift) & (0xffffffff >>> (32 - n))
        if (bits) {
          const to = k + padding
          const target = to >>> 5
          const offset = to & 31
          result[target]! |= bits << offset
          if (offset + n > 32) result[target + 1]! |= bits >>> (32 - offset)
        }
        k += n
      }
    }
    return result
  }
  // Whole masks are compared between surveys. Iterating every set bit
  // is expensive on maps with large permanent obstructions.
  equals(other: CellMask) {
    if (this === other) return true
    if (this.count !== other.count) return false
    if (this.words.length !== other.words.length) {
      for (const k of other) if (!this.has(k)) return false
      return true
    }
    for (let i = 0; i < this.words.length; i++) if (this.words[i] !== other.words[i]) return false
    if (this.extra) for (const k of this.extra) if (!other.extra?.has(k)) return false
    return true
  }
  copy(): CellMask {
    return new CellMask(this.words.slice(), this.extra && new Set(this.extra), this.count)
  }
}
