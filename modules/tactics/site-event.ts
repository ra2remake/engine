import type { Actor, GameWorld } from './model.js'
import { position } from './model.js'

// Maps without site triggers must retain their original event sequence.
export function siteChanged(w: GameWorld, target: Actor, change: 'destroy' | 'spy' | 'capture') {
  if (w.rules.map.triggers.some((t) => t.on.type === 'site:changed'))
    w.emit('site:changed', { ...position(target), change })
}
