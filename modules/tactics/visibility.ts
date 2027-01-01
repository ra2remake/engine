import type { GameWorld, Tactics, Point, ReadActor, ReadRules } from './model.js'
import { allied, sightOf } from './model.js'
import { center, facilities, level } from './base.js'

import type { System } from '../../packages/simulation/world.js'

type SightProfiles = ReturnType<typeof facilities>['profiles']

// Ordinary ground sight is projected down a cliff in isometric cells.
// Scans, aircraft and bridge layers keep their existing sight circles.
// A spotter above the cliff can disclose a target to another weapon.
function eyeLevel(rules: ReadRules, e: ReadActor, from: Point, unit?: ReadRules['units'][string]) {
  if (
    !rules.map.levels ||
    !rules.strategy?.timing ||
    from.under ||
    (unit ?? rules.units[e.type]!).movement === 'air' ||
    e.parts.service?.lift ||
    e.parts.service?.droppingUntil ||
    rules.map.tiles[from.y]?.[from.x] === 'j'
  )
    return -1
  return level(rules, from)
}

function withinSight(
  rules: ReadRules,
  eye: number,
  radius: number,
  x: number,
  y: number,
  tx: number,
  ty: number,
) {
  const dx = tx - x,
    dy = ty - y
  if (!radius) return !dx && !dy
  if (eye >= 0 && rules.map.tiles[ty]?.[tx] !== 'j') {
    const drop = eye - level(rules, { x: tx, y: ty })
    if (drop <= -4) return false
    if (drop >= 4) {
      const shift = Math.floor(drop / 2)
      const u = Math.abs(dx + shift),
        v = Math.abs(dy + shift)
      return Math.max(u, v) + Math.floor(Math.min(u, v) / 2) <= Math.min(radius, 10)
    }
  }
  return dx * dx + dy * dy <= radius * radius
}

export function personalSight(rules: ReadRules, e: ReadActor, from: Point, to: Point) {
  return withinSight(
    rules,
    to.under ? -1 : eyeLevel(rules, e, from),
    sightOf(rules, e),
    from.x,
    from.y,
    to.x,
    to.y,
  )
}

// Simulation memory is modified only by explore(). A detached snapshot
// lacks this token and is always compared by value.
const charts = new WeakMap<readonly number[], { revision: object; tick: number; direct: SightMask }>()
// Only a current simulation-owned exploration buffer certifies the direct
// sight used to populate it. Restored and arbitrary snapshots fall back to
// recomputing circles until the first committed exploration pass.
export function directSight(words: readonly number[], tick: number): Pick<SightMask, 'has'> | undefined {
  const current = charts.get(words)
  return current?.tick === tick ? current.direct : undefined
}

export function exploredCell(words: readonly number[] | undefined, key: number) {
  return !!(words && words[key >>> 5]! & (1 << (key & 31)))
}

// A foundation row may straddle a word boundary. Test its packed bits
// together, including spans wider than a word on custom maps.
export function exploredArea(
  words: readonly number[],
  key: number,
  stride: number,
  width: number,
  height: number,
) {
  for (let y = 0; y < height; y++, key += stride) {
    for (let start = key, end = key + width; start < end; ) {
      const count = Math.min(end - start, 32 - (start & 31))
      const mask = (0xffffffff >>> (32 - count)) << (start & 31)
      if (words[start >>> 5]! & mask) return true
      start += count
    }
  }
  return false
}

function orderedCells(words: Uint32Array | readonly number[]) {
  const sorted: number[] = []
  for (let i = 0; i < words.length; i++) {
    for (let bits = words[i]!; bits; bits &= bits - 1) sorted.push(i * 32 + 31 - Math.clz32(bits & -bits))
  }
  return sorted
}

function publicLauncher(rules: ReadRules, e: ReadActor, profile?: SightProfiles[number]) {
  if (!e.owner || profile?.spatial.launcher === false || e.parts.service?.buildUntil !== undefined) return
  if (profile) return profile.product
  return rules.strategy && rules.units[e.type]!.tags.includes('superweapon')
    ? rules.strategy.products[e.type]
    : undefined
}

// Large free-for-alls only need to traverse the sources of each alliance's
// direct sight. Store positions in the current roster, never live actors.
// Insert public launchers in place to preserve first-contact survey order.
export function sightSources(
  rules: ReadRules,
  players: readonly number[],
  entities: readonly ReadActor[],
  profiles?: SightProfiles,
) {
  if (players.length < 3 || entities.length < 128) return
  const byPlayer = new Map<number, number[]>()
  for (const id of players) {
    const group = players.find((p) => allied(rules, id, p))!
    byPlayer.set(id, byPlayer.get(group) ?? [])
  }
  const groups = new Set(byPlayer.values())
  if (groups.size < 3) return
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i]!
    if (publicLauncher(rules, e, profiles?.[i])) {
      for (const group of groups) group.push(i)
    } else byPlayer.get(e.owner)?.push(i)
  }
  return byPlayer
}

type SurveyMask = { words: readonly number[]; cells: number[] }

// Only geometry is cached. Occupants, cloaking, deposits and satellite
// jamming are tested against the current state on every observation.
export class SightMask {
  readonly #cells: Uint32Array
  #circles: number[] = []
  #scratch: number[] = []
  // Cache contiguous spans, never a house's visibility. The surface of
  // a cliff is static, while a unit's owner, passengers and sight can change.
  readonly #spans = new Map<number, number[]>()
  #ordered = false
  #coverage: Uint32Array | undefined
  readonly keys: number[] = []
  #visible: number[] | undefined
  get visible() {
    return (this.#visible ??= orderedCells(this.#cells))
  }
  constructor(private readonly rules: ReadRules) {
    const { width, height } = rules.map
    this.#cells = new Uint32Array(Math.ceil((width * height) / 32))
  }
  has(key: number) {
    return !!(this.#cells[key >>> 5]! & (1 << (key & 31)))
  }
  intersects(at: Point, width: number, height: number, seen: (key: number) => boolean) {
    for (let y = at.y; y < at.y + height; y++) {
      const offset = y * this.rules.map.width + at.x
      for (let x = 0; x < width; x++) if (seen(offset + x)) return true
    }
    return false
  }
  refresh(
    player: number,
    entities: readonly ReadActor[],
    scans: readonly { target: Point; range: number }[],
    collectKeys = true,
    sources?: readonly number[],
    profiles?: SightProfiles,
  ) {
    const circles = this.#scratch
    circles.length = 0
    const reveal = (at: Point, width: number, height: number) => {
      for (let j = -1; j <= height; j++)
        for (let i = -1; i <= width; i++) {
          const x = at.x + i,
            y = at.y + j
          if (x >= 0 && x < this.rules.map.width && y >= 0 && y < this.rules.map.height)
            circles.push(x, y, 0, -1)
        }
    }
    const count = sources?.length ?? entities.length
    for (let i = 0; i < count; i++) {
      const index = sources ? sources[i]! : i
      const e = entities[index]!
      const profile = profiles?.[index]
      if (e.parts.missile || e.parts.service?.mineRestUntil !== undefined) continue
      if (!allied(this.rules, player, e.owner)) {
        // A public launcher discloses its foundation and perimeter, never its
        // owner's sight circle. The same mask drives exploration and gaps.
        const launcher = publicLauncher(this.rules, e, profile)
        if (launcher) reveal(e.parts.position, launcher.width, launcher.height)
        continue
      }
      const d = profile?.product ?? this.rules.strategy?.products[e.type]
      const p = d?.width === 1 && d.height === 1 ? e.parts.position : center(this.rules, e)
      const radius = profile && !e.parts.service?.bunker ? profile.unit.sight : sightOf(this.rules, e)
      circles.push(p.x, p.y, radius, eyeLevel(this.rules, e, p, profile?.unit))
    }
    for (const { target, range } of scans) circles.push(target.x, target.y, range, -1)
    if ((!collectKeys || this.#ordered) && circles.length === this.#circles.length) {
      let i = 0
      while (i < circles.length && circles[i] === this.#circles[i]) i++
      if (i === circles.length) return false
    }
    this.#ordered = collectKeys
    this.#scratch = this.#circles
    this.#circles = circles
    this.keys.length = 0
    // A few movers in a large, mostly stationary formation shouldn't
    // reproject everyone's circles. Keep per-cell reference counts only
    // for this case. Ordered surveys always use the canonical pass.
    const track = !collectKeys && circles.length >= 384 * 4 && this.#cells.byteLength <= 65536
    if (track && this.#compact(circles)) {
      let before = this.#scratch
      if (!this.#coverage) {
        this.#coverage = new Uint32Array(this.#cells.length * 32)
        this.#cells.fill(0)
        before = []
      }
      this.#adjust(before, circles, this.#coverage)
    } else {
      this.#coverage = undefined
      this.#cells.fill(0)
      for (let i = 0; i < circles.length; i += 4)
        this.#add(circles[i]!, circles[i + 1]!, circles[i + 2]!, circles[i + 3]!)
    }
    // The public list is sorted, while the field projection depends on
    // the original encounter order. Never edit an earlier frame's list.
    this.#visible = undefined
    return true
  }
  remember(words: number[]) {
    let changed = false
    for (let i = 0; i < words.length; i++) {
      const bits = this.#cells[i]!
      if (!bits) continue
      const known = words[i]!
      const next = (known | bits) >>> 0
      if (next !== known) {
        words[i] = next
        changed = true
      }
    }
    return changed
  }
  // Snapshot data can be reallocated on every tick. Compare the words,
  // never array identity, and keep earlier published lists immutable.
  #matching = new WeakSet<object>()
  #history: SurveyMask = { words: [], cells: [] }
  #blocked: readonly number[] = []
  #filtered: SurveyMask = { words: [], cells: [] }
  history(words: readonly number[], blind: ReadonlySet<number>, cells?: readonly number[]) {
    return this.exploration(words, blind, cells).cells
  }
  exploration(words: readonly number[], blind: ReadonlySet<number>, cells?: readonly number[]) {
    const revision = charts.get(words)?.revision
    if (!revision || !this.#matching.has(revision)) {
      const last = this.#history.words
      if (words.length !== last.length || words.some((bits, i) => bits !== last[i])) {
        this.#history = { words: words.slice(), cells: orderedCells(words) }
        this.#blocked = []
        this.#matching = new WeakSet<object>()
      }
      if (revision) this.#matching.add(revision)
    }
    if (!blind.size) return this.#history
    // A stationary jammer can hide the same cells for thousands of frames.
    if (
      this.#blocked !== cells &&
      (this.#blocked.length !== blind.size || !this.#blocked.every((k) => blind.has(k)))
    ) {
      this.#blocked = cells ?? [...blind]
      // Clear jammed bits on a private copy before expanding the list.
      // Never write to the simulation's memory or an earlier projection.
      const filtered = this.#history.words.slice()
      for (const key of blind) {
        const index = key >>> 5
        if (index < filtered.length) filtered[index] = filtered[index]! & ~(1 << (key & 31))
      }
      this.#filtered = { words: filtered, cells: orderedCells(filtered) }
    }
    return this.#filtered
  }
  #compact(circles: readonly number[]) {
    for (let i = 2; i < circles.length; i += 4) if (circles[i]! > 20) return false
    return true
  }
  #adjust(before: readonly number[], after: readonly number[], coverage: Uint32Array) {
    // Circle identities do not matter to a union. Skip a common suffix
    // as well as a prefix when a casualty shifts the observation order.
    let lo = 0,
      a = before.length,
      b = after.length
    const same = (i: number, j: number) =>
      before[i] === after[j] &&
      before[i + 1] === after[j + 1] &&
      before[i + 2] === after[j + 2] &&
      before[i + 3] === after[j + 3]
    while (a > lo && b > lo && same(a - 4, b - 4)) {
      a -= 4
      b -= 4
    }
    while (lo < a && lo < b && same(lo, lo)) lo += 4
    for (let i = lo; i < a || i < b; i += 4) {
      if (i < a && i < b && same(i, i)) continue
      if (i < a) this.#change(before[i]!, before[i + 1]!, before[i + 2]!, before[i + 3]!, coverage, -1)
      if (i < b) this.#change(after[i]!, after[i + 1]!, after[i + 2]!, after[i + 3]!, coverage, 1)
    }
  }
  #ranges(x: number, y: number, r: number, z: number) {
    const { width, height } = this.rules.map
    const key = ((z < 0 ? -r - 1 : r) * height + y) * width + x
    const known = this.#spans.get(key)
    if (known) return known
    const spans: number[] = []
    const extra = z < 4 || !r ? 0 : Math.floor(z / 2)
    for (let ty = Math.max(0, y - r - extra); ty <= Math.min(height - 1, y + r); ty++) {
      const base = ty * width
      if (z < 0) {
        const reach = Math.floor(Math.sqrt(r * r - (ty - y) ** 2))
        spans.push(base + Math.max(0, x - reach), base + Math.min(width - 1, x + reach))
        continue
      }
      const end = Math.min(width - 1, x + r)
      let left = -1
      for (let tx = Math.max(0, x - r - extra); tx <= end; tx++) {
        if (withinSight(this.rules, z, r, x, y, tx, ty)) {
          if (left < 0) left = tx
        } else if (left >= 0) {
          spans.push(base + left, base + tx - 1)
          left = -1
        }
      }
      if (left >= 0) spans.push(base + left, base + end)
    }
    if (spans.length <= 256 && Object.isFrozen(this.rules)) {
      if (this.#spans.size >= 4096) this.#spans.clear()
      this.#spans.set(key, spans)
    }
    return spans
  }
  #change(x: number, y: number, r: number, z: number, coverage: Uint32Array, delta: 1 | -1) {
    const spans = this.#ranges(x, y, r, z)
    for (let i = 0; i < spans.length; i += 2)
      for (let k = spans[i]!; k <= spans[i + 1]!; k++) {
        const count = (coverage[k] = coverage[k]! + delta)
        if (count === 0) this.#cells[k >>> 5] = this.#cells[k >>> 5]! & ~(1 << (k & 31))
        else if (count === 1 && delta > 0) this.#cells[k >>> 5] = this.#cells[k >>> 5]! | (1 << (k & 31))
      }
  }
  #add(x0: number, y0: number, radius: number, z: number) {
    const spans = this.#ranges(x0, y0, radius, z)
    for (let i = 0; i < spans.length; i += 2) {
      const left = spans[i]!,
        right = spans[i + 1]!
      // Fill one span at a time. A large formation overlaps thousands
      // of adjacent cells. Only the first observer of a bit contributes
      // to the encounter order used by the non-persistent ore survey.
      if (left > right) continue
      const first = left >>> 5,
        last = right >>> 5
      for (let word = first; word <= last; word++) {
        let mask = word === first ? -1 << (left & 31) : -1
        if (word === last) mask &= 0xffffffff >>> (31 - (right & 31))
        const previous = this.#cells[word]!
        this.#cells[word] = previous | mask
        if (this.#ordered)
          for (let added = mask & ~previous; added; added &= added - 1)
            this.keys.push(word * 32 + 31 - Math.clz32(added & -added))
      }
    }
  }
}

// Exploration is authoritative when scouting grants lasting vision.
// Store packed words in the simulation, independent of seat subscriptions.
const surveys = new WeakMap<GameWorld, Map<number, SightMask>>()
export function explore(w: GameWorld, tick: number) {
  const map = w.rules.map
  if (map.match?.fogOfWar !== false) return
  const economy = w.globals.economy!
  if (map.match.explored && !w.state.players.some((id) => economy.houses[id]!.shroudedAt)) return
  const memory = (economy.exploration ??= {})
  let masks = surveys.get(w)
  if (!masks) surveys.set(w, (masks = new Map()))
  const actors = w.roster()
  // Only type data comes from the roster. Recheck the current owner, crew,
  // construction and flight state before contributing to an alliance's sight.
  const profiles = w.rules.strategy ? facilities(w).profiles : undefined
  const sources = sightSources(w.rules, w.state.players, actors, profiles)
  const updated = new Map<number, boolean>()
  for (const id of w.state.players) {
    if (map.match.explored && !economy.houses[id]!.shroudedAt) continue
    const fresh = !memory[id]
    const words = (memory[id] ??= Array<number>(Math.ceil((map.width * map.height) / 32)).fill(0))
    const erased = economy.houses[id]!.shroudedAt === tick
    if (erased) words.fill(0)
    // Allies share only today's direct sight. The remembered words
    // belong to each player and may have been erased independently.
    const group = w.state.players.find((p) => allied(w.rules, id, p))!
    let mask = masks.get(group)
    if (!mask) masks.set(group, (mask = new SightMask(w.rules)))
    if (!updated.has(group)) {
      const scans = economy.scans.filter((scan) => scan.until >= tick && allied(w.rules, id, scan.owner))
      updated.set(group, mask.refresh(id, actors, scans, false, sources?.get(id), profiles))
    }
    const current = charts.get(words)
    const changed = (fresh || updated.get(group) || erased) && mask.remember(words)
    if (!current || changed || erased) charts.set(words, { revision: {}, tick, direct: mask })
    else {
      current.tick = tick
      current.direct = mask
    }
  }
}

export const exploration: System<Tactics> = {
  id: 'visibility:explore',
  version: '2',
  after: ['objectives:victory'],
  update(w) {
    explore(w, w.tick + 1)
  },
}
