import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { check, identifier, record } from '../../packages/contracts/data.js'
import { readAddons } from '../mods.js'
import { scope, packageFile, type Candidate } from './packages.js'
export function modMapCache(root: string, owner: string) {
  return resolve(root, 'dist/mod-maps', 'mod-' + encodeURIComponent(identifier(owner)))
}

export function manifest(root: string, key: string) {
  const path = resolve(root, key + '.json')
  if (!existsSync(path)) return
  const stat = lstatSync(path)
  check(stat.isFile() && stat.size < 8 * 1024 * 1024, 'INVALID_MANIFEST')
  const pack = readAddons([readFileSync(path, 'utf8')])
  check(pack.length === 1, 'INVALID_MANIFEST')
  return pack[0]!
}

// Executable providers are installed packages only. Imported JSON cannot register code.
export function botTypes(owner: string, folder: string, packages: ReadonlyMap<string, Candidate>) {
  const name = scope + folder
  const pkg = packages.get(name)
  const bots = pkg?.bots
  // A fork can reuse an installed controller provider. Never accept a file
  // path from content or dispatch an ID the referenced package did not list.
  const provider = typeof pkg?.botSource === 'string' ? pkg.botSource : folder
  const source = packages.get(scope + provider)
  if (
    !Array.isArray(bots) ||
    !Array.isArray(source?.bots) ||
    !packageFile(scope + provider + '/bots.js', packages)
  )
    return []
  const declared = new Set(source.bots.flatMap((b) => (record(b) ? [b.id] : [])))
  return bots.flatMap((bot) => {
    if (!record(bot) || typeof bot.label !== 'string' || !bot.label.trim()) return []
    const id = bot.id
    if (!declared.has(id)) return []
    if (
      typeof id !== 'string' ||
      !/^[a-z][a-z0-9_.:-]{0,95}$/.test(id) ||
      ['human', 'manual', 'bot', 'prototype'].includes(id) ||
      Object.hasOwn(Object.prototype, id)
    )
      return []
    const hint = typeof bot.hint === 'string' ? { hint: bot.hint } : {}
    return [{ owner, folder: provider, id, label: bot.label, preferred: bot.preferred === true, ...hint }]
  })
}
