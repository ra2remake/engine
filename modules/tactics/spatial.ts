import type { Actor, ReadActor, ReadRules, Point } from './model.js'
import { position, sightOf } from './model.js'
import { center, level } from './base.js'

interface WindowResult<A> {
  left: number
  right: number
  top: number
  bottom: number
  ordered: boolean
  items: readonly A[]
}
// Resolve product metadata once per distinct type. Only share it between
// phases for immutable rules. Actor positions and ownership stay live.
interface Profile {
  width: number
  height: number
  sight: number
  launcher: boolean
  satellite: boolean
  screen: boolean
  air: boolean
}
const profiles = new WeakMap<ReadRules, Map<string, Profile>>()
const size = 8
const sector = (coordinate: number) => Math.floor(coordinate / size)

// A broad phase for a single interval with fixed positions and membership.
// The exact test (circle, nearest foundation cell, sight, etc.) stays with
// the caller. Index each anchor once and extend queries by the largest
// possible footprint so that large buildings cannot disappear at an edge.
export class Vicinity<A extends ReadActor = Actor> {
  // Sector heads followed by one next link per actor. A zero link
  // terminates a list, so actor indices are stored one-based.
  readonly #buckets: Uint32Array | undefined
  // Adjacent units often scan exactly the same sectors, in one fixed
  // phase. Cache only the candidate list, never diplomacy, line of sight,
  // allegiance, range checks or the chosen target.
  readonly #windows: WindowResult<A>[] = []
  readonly #stride: number
  readonly #rows: number
  #left = 0
  #up = 0
  #sight = 1
  // Simultaneous flights can reserve different cells yet have identical
  // subcell coordinates. Keep a stable list for blast checks in 3D.
  readonly airUnits: A[] = []
  readonly launchers: A[] = []
  readonly satellites: A[] = []
  readonly screens: A[] = []
  constructor(
    rules: ReadRules,
    private readonly actors: readonly A[],
  ) {
    this.#stride = Math.ceil(rules.map.width / size)
    this.#rows = Math.ceil(rules.map.height / size)
    let types = profiles.get(rules)
    if (!types) {
      types = new Map()
      if (Object.isFrozen(rules)) profiles.set(rules, types)
    }
    for (const e of actors) {
      let d = types.get(e.type)
      if (!d) {
        const product = rules.strategy!.products[e.type]!,
          unit = rules.units[e.type]!
        d = {
          width: product.width,
          height: product.height,
          sight: Math.max(unit.sight, product.sensors, product.detectDisguiseRange ?? 0),
          launcher: unit.tags.includes('superweapon'),
          satellite: unit.tags.includes('satellite'),
          screen: !!product.gapRadius,
          air: unit.movement === 'air',
        }
        types.set(e.type, d)
      }
      if (d.air || e.parts.service?.lift || e.parts.service?.droppingUntil) this.airUnits.push(e)
      if (e.owner) {
        // Downhill sight can extend past the flat circle toward lower x/y.
        // The exact terrain check still belongs to the viewer.
        const reach = Math.max(d.sight, e.parts.service?.bunker ? sightOf(rules, e) : 0)
        const extra =
          actors.length >= 64 && !d.air && rules.map.levels && rules.strategy?.timing
            ? Math.floor(level(rules, center(rules, e)) / 2)
            : 0
        this.#sight = Math.max(this.#sight, reach + extra)
        if (d.launcher) this.launchers.push(e)
        if (d.satellite) this.satellites.push(e)
        if (d.screen) this.screens.push(e)
      }
      if (actors.length < 64) continue
      this.#left = Math.max(this.#left, d.width - 1)
      this.#up = Math.max(this.#up, d.height - 1)
    }
    if (actors.length >= 64) {
      const count = this.#stride * this.#rows
      const links = new Uint32Array(count + actors.length)
      // Insert backwards so an unordered query still visits each
      // sector in the original simulation order.
      for (let i = actors.length - 1; i >= 0; i--) {
        const p = position(actors[i]!)
        const key = sector(p.y) * this.#stride + sector(p.x)
        if (key < 0 || key >= count) continue
        links[count + i] = links[key]!
        links[key] = i + 1
      }
      this.#buckets = links
    }
  }
  viewers(at: Point, width = 1, height = 1) {
    return this.near(at, this.#sight, width, height)
  }
  ordered(at: Point, radius: number) {
    return this.near(at, radius, 1, 1, true)
  }
  near(at: Point, radius: number, width = 1, height = 1, ordered = false): readonly A[] {
    const links = this.#buckets
    if (!links) return this.actors
    const left = Math.max(0, sector(at.x - radius - this.#left))
    const top = Math.max(0, sector(at.y - radius - this.#up))
    const right = Math.min(this.#stride - 1, sector(at.x + width - 1 + radius))
    const bottom = Math.min(this.#rows - 1, sector(at.y + height - 1 + radius))
    if ((right - left + 1) * (bottom - top + 1) >= this.actors.length) return this.actors
    const slot = (left * 127 + right * 41 + top * 47 + bottom * 13 + Number(ordered)) & 63
    const previous = this.#windows[slot]
    if (
      previous &&
      previous.left === left &&
      previous.right === right &&
      previous.top === top &&
      previous.bottom === bottom &&
      previous.ordered === ordered
    )
      return previous.items
    const result: A[] = []
    const count = this.#stride * this.#rows
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        for (let i = links[y * this.#stride + x]!; i; i = links[count + i - 1]!)
          result.push(this.actors[i - 1]!)
      }
    }
    if (ordered) result.sort((a, b) => a.id - b.id)
    this.#windows[slot] = { left, right, top, bottom, ordered, items: result }
    return result
  }
}
