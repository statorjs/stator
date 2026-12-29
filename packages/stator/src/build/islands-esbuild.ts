import { realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { BundleIslandsOptions, IslandAsset, IslandBundler } from './islands.ts'
import {
  assertRunsInBrowser,
  isMachineModule,
  machineImportUse,
  machineName,
  serverImportError,
  serverImports,
  stripEventMaps,
} from './machines.ts'

/**
 * The island bundler behind the `bundleIslands` seam: one esbuild build over
 * every island entry, `splitting: true` so
 * shared modules — the client runtime above all — land in shared chunks
 * instead of duplicating per island.
 *
 * The contract `islands.ts` defines: entries are
 * `.stator` sources (compiled to their client module here) or prebuilt client
 * entry modules; server-machine imports (a module under `machinesDir`, or any
 * module `machines.ts` reads as one) collapse to `{ name }` stubs; nothing
 * is written — callers own the assets.
 */

const norm = (p: string): string => p.replace(/\\/g, '/')

const STUB_NS = 'stator-machine-stub'

const realPath = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/** Extensions an island may reference by URL; emitted as hashed files, never
 *  inlined (the seam contract). */
const FILE_LOADERS: Record<string, 'file'> = Object.fromEntries(
  ['.wasm', '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.woff', '.woff2'].map((e) => [
    e,
    'file' as const,
  ]),
)

export const bundleIslandsEsbuild: IslandBundler = async (opts: BundleIslandsOptions) => {
  const [{ build }, { compile, regionResolverFor }] = await Promise.all([
    import('esbuild'),
    import('../compiler/index.ts'),
  ])
  const publicPath = opts.publicPath ?? '/static/assets/'
  const root = resolve(opts.root)
  const machinesDir = resolve(opts.machinesDir)
  const outDir = resolve(root, '.stator-island-out') // virtual — write: false
  // Both spellings: the bundler reports real paths, and the app root may be
  // reached through a symlink.
  const machinesDirs = [...new Set([machinesDir, realPath(machinesDir)])]
  const inMachinesDir = (abs: string): boolean =>
    machinesDirs.some((dir) => abs === dir || abs.startsWith(dir + sep))

  const entryPoints = opts.entries.map((entry) => ({
    in: resolve(entry.file),
    // A package island's rel is `@scope/pkg/…`: the `@` is legal in a URL
    // path but reads as noise in an asset name.
    out: entry.rel
      .replace(/\.stator$/, '')
      .replace(/^@/, '')
      .replace(/[\\/]/g, '_'),
  }))
  // Keyed by real path: that is how the bundler names an entry, however the
  // caller spelled it.
  const byFile = new Map(opts.entries.map((e) => [norm(realPath(resolve(e.file))), e]))

  // esbuild does not rewrite `new URL('./x', import.meta.url)` to an emitted
  // asset, so the seam does it here: each URL-referenced relative
  // asset becomes an import (the file loader emits it hashed and exports its
  // public URL, root-absolute under `publicPath`, so the `new URL` still
  // resolves). Only string-literal relative specifiers are rewritten.
  const URL_ASSET_RE = /new\s+URL\(\s*(['"])(\.{1,2}\/[^'"\n]+)\1\s*,\s*import\.meta\.url\s*\)/g
  const rewriteUrlAssets = (code: string): string => {
    let n = 0
    const imports: string[] = []
    const out = code.replace(URL_ASSET_RE, (_m, _q: string, spec: string) => {
      const id = `__stator_url_asset_${n++}`
      imports.push(`import ${id} from ${JSON.stringify(spec)}`)
      return `new URL(${id}, import.meta.url)`
    })
    // On the first line, not lines of their own: an input source map (a
    // compiled island's, or a published entry's) keeps every line it maps.
    return imports.length === 0 ? code : `${imports.join('; ')}; ${out}`
  }

  const statorPlugin = {
    name: 'stator-client',
    setup(b: import('esbuild').PluginBuild) {
      b.onLoad({ filter: /\.stator$/ }, async (args) => {
        const source = await readFile(args.path, 'utf8')
        const kind = /[\\/]routes[\\/].*\.stator$/.test(args.path) ? 'route' : 'component'
        const result = compile(source, {
          id: args.path,
          kind,
          resolveRegions: regionResolverFor(args.path, source),
          // A mapped bundle (dev) chains the island's own map through esbuild,
          // so browser devtools show the .stator script and its wiring.
          ...(opts.sourcemap ? { sourceMap: { source: args.path } } : {}),
        })
        return {
          contents: result.isClient ? rewriteUrlAssets(result.clientCode) : 'export {}',
          loader: 'ts',
          resolveDir: dirname(args.path),
        }
      })
      b.onLoad({ filter: /\.(ts|mts|js|mjs)$/ }, async (args) => {
        const source = await readFile(args.path, 'utf8')
        // A machine an island runs ships no schema: the argument of each
        // `events()` call goes, and the bundler then drops a validator that
        // nothing else in the bundle uses. The browser never validates, and
        // its event types were checked from the source before any bundling.
        const rewritten = stripEventMaps(rewriteUrlAssets(source), args.path)
        if (rewritten === source) return undefined
        return {
          contents: rewritten,
          loader: args.path.endsWith('js') ? 'js' : 'ts',
          resolveDir: dirname(args.path),
        }
      })
    },
  }

  const machineStubPlugin = {
    name: 'stator-machine-stub',
    setup(b: import('esbuild').PluginBuild) {
      const isMachine = (file: string): boolean => inMachinesDir(file) || isMachineModule(file)
      // The server entry is server code. Named here, with what was imported,
      // before the bundler fails on a Node built-in somewhere inside it.
      b.onResolve({ filter: /^@statorjs\/stator\/server$/ }, async (args) => {
        const names = args.importer ? await serverImports(args.importer) : []
        return { errors: [{ text: serverImportError(args.importer, names, root) }] }
      })
      // Every import, however it is spelled: the decision is made on the file
      // the bundler itself resolves, so a tsconfig `paths` alias, a package
      // `imports` entry, a `.js` specifier for a `.ts` file and a package's
      // own machine are all the module they resolve to, not a way round the stub.
      b.onResolve({ filter: /.*/ }, async (args) => {
        if (args.namespace === STUB_NS || args.pluginData?.statorResolved) return null
        if (args.kind === 'entry-point') return null
        const resolved = await b.resolve(args.path, {
          kind: args.kind,
          importer: args.importer,
          resolveDir: args.resolveDir,
          pluginData: { statorResolved: true },
        })
        let file: string | undefined
        if (resolved.errors.length === 0 && !resolved.external && resolved.namespace === 'file') {
          file = resolved.path
        } else if (/^[./]/.test(args.path)) {
          // Unresolvable, but written into machines/: stub it, so the failure
          // names the machine and not a missing file.
          const base = isAbsolute(args.path) ? args.path : resolve(args.resolveDir, args.path)
          file = [base, `${base}.ts`, `${base}.js`].find(inMachinesDir)
          if (file) return { path: file, namespace: STUB_NS }
        }
        if (!file || !isMachine(file)) return null
        // What the importing script does with the machine decides: its code
        // when the script runs it, its { name } when it only addresses it.
        const use = args.importer
          ? machineImportUse(args.importer, args.path, {
              lenient: isMachine(args.importer),
              root,
            })
          : undefined
        if (use?.kind === 'error') return { errors: [{ text: `stator: ${use.message}` }] }
        if (use?.kind === 'real') {
          await assertRunsInBrowser(file, args.importer, use.runs, root)
          return null
        }
        return { path: file, namespace: STUB_NS }
      })
      b.onLoad({ filter: /.*/, namespace: STUB_NS }, async (args) => {
        const name = await machineName(
          args.path,
          'stator: cannot stub a server-machine import for the client bundle',
        )
        // In dev the stub says where it came from, for use()'s error.
        const stub = opts.sourcemap ? { name, __stub: norm(relative(root, args.path)) } : { name }
        // `at(key)` names one instance of a machine with a key, as the def's
        // own does on the server. The server decides whether the key fits.
        const contents =
          `const machine = ${JSON.stringify(stub)}\n` +
          'machine.at = (key) => ({ __statorMachineAt: true, def: machine, key })\n' +
          'export default machine\n'
        return { contents, loader: 'js' }
      })
    },
  }

  const result = await build({
    absWorkingDir: root,
    entryPoints,
    outdir: outDir,
    bundle: true,
    splitting: true,
    format: 'esm',
    write: false,
    metafile: true,
    // Dev bundles (the mapped ones) keep their identifiers, so the debugger's
    // scope shows `clouds`, not a minified `z`; production stays minified.
    minify: !opts.sourcemap,
    publicPath,
    sourcemap: opts.sourcemap ? 'inline' : false,
    entryNames: '[name]-[hash]',
    chunkNames: 'chunks/[name]-[hash]',
    assetNames: '[name]-[hash]',
    loader: FILE_LOADERS,
    logLevel: 'warning',
    plugins: [machineStubPlugin, statorPlugin],
  })

  const assets: IslandAsset[] = result.outputFiles.map((f) => {
    const fileName = norm(relative(outDir, f.path))
    return fileName.endsWith('.js')
      ? { fileName, source: f.text }
      : { fileName, source: f.contents }
  })

  const modules = new Set<string>()
  for (const key of Object.keys(result.metafile.inputs)) {
    if (key.startsWith(`${STUB_NS}:`)) modules.add(norm(key.slice(STUB_NS.length + 1)))
    else modules.add(norm(resolve(root, key)))
  }

  const islandUrls: Record<string, string> = {}
  for (const [outPath, meta] of Object.entries(result.metafile.outputs)) {
    if (!meta.entryPoint) continue
    const entry = byFile.get(norm(realPath(resolve(root, meta.entryPoint))))
    if (entry) islandUrls[entry.rel] = publicPath + norm(relative(outDir, resolve(root, outPath)))
  }
  for (const entry of opts.entries) {
    if (!islandUrls[entry.rel])
      throw new Error(`stator: island "${entry.rel}" missing from the bundle output`)
  }

  return { islandUrls, assets, modules: [...modules] }
}
