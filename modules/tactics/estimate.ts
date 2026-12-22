import { service } from './base.js'
import type { Actor, GameWorld } from './model.js'
import { percentFloor } from './precision.js'
import { trained } from './veterancy.js'

// TechnoClass +0x70 is a targeting estimate, not actual damage.
// 0x6F9F6E clamps it to current health and recovers one point on
// frames whose bit 2 is set. Only a recovery tick floors it at -30.
export function refreshEstimate(e: Actor, tick: number) {
  const s = service(e)
  if (s.estimatedHp === undefined) return
  if (tick & 4) s.estimatedHp = Math.max(-30, s.estimatedHp) + 1
  if (s.estimatedHp >= e.parts.health.hp) delete s.estimatedHp
}

// Both acquisition (0x7099B0) and each shot (0x6FE61D) call 0x6FDB80.
// This reserves one full-strength hit, independently of the later fuse,
// scatter, impact location or actual armor of a splash victim.
export function reserveHit(w: GameWorld, e: Actor, target: Actor, id: string) {
  const cfg = w.rules.strategy!,
    meta = cfg.weapons[id]!,
    gun = w.rules.weapons[id]!
  if (
    !cfg.timing ||
    meta.inaccurate ||
    gun.mode !== 'damage' ||
    gun.damage <= 0 ||
    e.owner === target.owner
  )
    return
  const t = service(target),
    armor = w.rules.units[target.type]!.armor
  const ratio = gun.verses[armor] ?? 0
  if (!ratio) return
  let power = Math.floor((gun.damage * service(e).attackBoost) / 100)
  if (trained(w.rules, e, 'firepower')) power = Math.floor((power * cfg.veteranDamage) / 100)
  power = Math.floor((power * 100) / t.armorBoost)
  if (trained(w.rules, target, 'stronger')) power = Math.floor((power * 100) / cfg.veteranArmor)
  const hit = Math.min(cfg.maxDamage ?? 10000, percentFloor(Math.max(1, power), ratio))
  if (hit > 0) t.estimatedHp = (t.estimatedHp ?? target.parts.health.hp) - hit
}

// VHPScan=Strong rejects an already covered contact (0x6F7CF7).
// Normal changes target priority instead (0x6F872A). Explicit orders
// and previously assigned guns keep their target in either case.
export function targetWeight(
  w: GameWorld,
  target: Actor,
  mode: 'strong' | 'normal' | 'none' | undefined,
) {
  if (!mode || mode === 'none') return 1
  const hp = service(target).estimatedHp ?? target.parts.health.hp
  if (mode === 'strong') return hp <= 0 ? 0 : 1
  return hp <= 0 ? 0.5 : hp * 2 <= w.rules.units[target.type]!.hp ? 2 : 1
}
