import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
export const scope = '@ra2remake/'
export type Candidate = {
  dir: string
  local: boolean
  name: string
  mod?: unknown
  network?: unknown
  version?: string
  bots?: unknown
  botSource?: unknown
  bundled?: boolean
  indexedSources?: unknown
  main?: string
  exports?: Record<string, string> | string
  dependencies: string[]
}
function dirs(path: string) {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((e) => e.isDirectory() || e.isSymbolicLink())
      .map((e) => e.name)
      .sort()
  } catch {
    return []
  }
}
export function scanPackages(
  root: string,
  options: { installedOnly?: boolean; extraNodes?: string[]; base?: string } = {},
) {
  const found = new Map<string, Candidate>()
  function add(dir: string, local: boolean, expected?: string) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8').replace(/^\uFEFF/, ''))
      const name = pkg.name
      if (
        typeof name !== 'string' ||
        !/^@ra2remake\/[a-z0-9][a-z0-9._-]*$/.test(name) ||
        found.has(name) ||
        (expected && name !== expected)
      )
        return
      found.set(name, {
        name,
        dir: realpathSync(dir),
        local,
        mod: pkg.ra2remake?.mod,
        version: pkg.version,
        network: pkg.ra2remake?.network,
        bots: pkg.ra2remake?.bots,
        botSource: pkg.ra2remake?.botSource,
        bundled: pkg.ra2remake?.maps === true,
        indexedSources: pkg.ra2remake?.indexedSources,
        main: pkg.main,
        exports: pkg.exports,
        dependencies: [
          ...new Set([
            ...Object.keys(pkg.dependencies ?? {}).filter((key) => !pkg.optionalDependencies?.[key]),
            ...Object.keys(pkg.peerDependencies ?? {}).filter(
              (key) => !pkg.peerDependenciesMeta?.[key]?.optional,
            ),
          ]),
        ],
      })
    } catch {
      /* Ignore unrelated directories and broken links. */
    }
  }
  if (!options.installedOnly)
    for (const dir of [root, join(root, 'mods')]) {
      for (const id of dirs(dir))
        if (!id.startsWith('.') && id !== 'node_modules') add(join(dir, id), true)
    }
  const nodes = new Set<string>()
  for (const base of [
    ...(options.base ? [options.base] : []),
    ...['web', 'game', 'engine', 'view', 'server', 'client'].map(
      (n) => found.get(scope + n)?.dir ?? join(root, n),
    ),
    root,
  ]) {
    for (const path of createRequire(join(base, 'package.json')).resolve.paths(scope + 'engine') ?? [])
      if (path.endsWith(sep + 'node_modules')) nodes.add(path)
  }
  for (const path of options.extraNodes ?? []) nodes.add(path)
  for (const node of nodes) {
    const dir = join(node, '@ra2remake')
    for (const id of dirs(dir)) add(join(dir, id), false, scope + id)
  }
  return found
}
// npm packages with only subpath exports need not expose a main entry.
export function missingDependencies(pkg: Candidate, packages: ReadonlyMap<string, Candidate>) {
  const require = createRequire(resolve(pkg.dir, 'package.json'))
  return pkg.dependencies.filter((dep) => {
    if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/i.test(dep)) return true
    if (packages.has(dep)) return false
    try {
      require.resolve(dep)
      return false
    } catch {
      return !require.resolve.paths(dep)?.some((d) => existsSync(resolve(d, dep, 'package.json')))
    }
  })
}
export function packageFile(specifier: string, packages: ReadonlyMap<string, Candidate>) {
  if (!specifier.startsWith(scope)) return
  const [id, ...rest] = specifier.slice(scope.length).split('/')
  const pkg = packages.get(scope + id)
  if (!pkg || rest.some((s) => !s || s === '.' || s === '..' || s.includes('\\'))) return
  const key = rest.join('/')
  const exp = pkg.exports
  const entry =
    typeof exp === 'string'
      ? !key
        ? exp
        : undefined
      : (exp?.[key ? './' + key : '.'] ??
        (key && typeof exp?.['./*'] === 'string' ? exp['./*'].replace('*', key) : undefined))
  const target = typeof entry === 'string' ? entry : key || pkg.main || 'index.js'
  const file = resolve(pkg.dir, target)
  if (file.startsWith(pkg.dir + sep) && existsSync(file)) return file
  return undefined
}
export function registerPackages(packages: ReadonlyMap<string, Candidate>) {
  return registerHooks({
    resolve(specifier, ctx, next) {
      const file = packageFile(specifier, packages)
      return file ? { url: pathToFileURL(file).href, shortCircuit: true } : next(specifier, ctx)
    },
  })
}
