import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type BuildOptions, build, version as esbuildVersion } from 'esbuild'
import type { AnyMachineDef } from '../engine/index.ts'

/**
 * The per-machine code hash — the fingerprint behind "sessions never outlive
 * the code that made them".
 *
 * Each machine file is bundled by esbuild — tree-shaken, minified, in memory —
 * and the bundle is hashed. The hash therefore changes exactly when code that
 * can execute as part of the machine changes: a guard, action, effect,
 * selector, state, event key or context default, in the machine file or in any
 * module it reaches. Comments, whitespace and exports the machine never uses
 * don't move it. The bundle is a MEASUREMENT, never written or run: what runs
 * stays plain modules with shared instances.
 *
 * Bare specifiers are resolved first and then sorted by where they land:
 *  - the framework (`@statorjs/stator`) and Node builtins — external; the
 *    framework contributes the ENGINE HASH below instead, builtins are the
 *    runtime's;
 *  - a package under `node_modules` — external, never bundled (native addons
 *    can't be), but its `name@version` IS a hash input for every machine whose
 *    graph reaches it. A machine that re-exports a chart from a package
 *    (`export * from '@indiepub/stator/machines/owner'`) bundles to a one-line
 *    re-export, so without this a package bump that rewrote the chart's guards
 *    would never reset its sessions — the false negative the policy forbids.
 *    The package boundary is the version: a package's own dependency bumps
 *    don't show, which its version is expected to carry;
 *  - anything else — a tsconfig `paths` alias into app code, a workspace-linked
 *    package — is bundled and content-hashed like a relative import;
 *  - unresolvable — external with no version entry, so the hash never fails a
 *    build the loader wouldn't fail too.
 *  - `.stator` files are external (a machine has no business importing one).
 *
 * The engine hash — the framework's own contribution. What executes as part
 * of a machine is not "Stator" but the engine (`engine/*`) and the actor host:
 * the modules that build actors, hydrate and persist snapshots, and run
 * effects and timers (`ENGINE_HOST`). That closure is measured the same way
 * (one esbuild pass, tree-shaken, minified, never written) and its digest is
 * an input to every machine's hash. Everything else the closure reaches —
 * SSE fan-out, the renderer's diff path, logging — is cut: externalized under
 * a stable `stator:` id, so a release that touches only those leaves sessions
 * alone. Before this the package VERSION was the input, and every release
 * reset every session in every app. The bundled and cut sets are pinned by
 * `tests/engine-hash.test.ts`, so a new import edge is a deliberate decision.
 *
 * Sibling machines are NOT external: a machine that imports another often
 * takes values from it (`weather.ts` mirrors `DEFAULT_CLOCK` from
 * `settings.ts` into its own context), and a default changed in the sibling
 * must reset the importer too. The cost is over-reset — a machine imported only
 * for identity (`peers: [Sibling]`) still resets its importers
 * when it changes — which the principle permits; a missed reset it does not.
 *
 * Event schemas. A schema is code that decides what gets into a session, so
 * the bundle is measured with the `events()` map in and a schema edit moves
 * the hash. A validator's patch release should not: every machine with a
 * payload schema would reset on each one. So, in the same pass, each machine
 * is bundled twice more for comparison: as written, and with the argument of
 * every `events()` call in its graph taken out (`stripEventMaps`, the island
 * bundler's rewrite). A package the first of those imports and the second
 * does not is reached only through the map, and contributes `name@major`
 * (`name@0.minor` below 1.0) in place of `name@version`: its major still
 * resets sessions, on the assumption that a validator follows semantic
 * versioning. The rewrite also frees a schema declared beside the map in
 * the same file. It cannot free one that sits in another module the machine
 * bundles for some other reason (a `lib/rules.ts` holding both a schema and
 * a function a guard calls): that validator keeps its full version, which
 * errs toward a reset. A machine with no `events()` call bundles the same
 * both times and hashes as before.
 *
 * One esbuild invocation hashes every machine, so build-time cost does not
 * scale with the number of calls; `stator build` fails on a machine whose
 * closure cannot be bundled (an import problem that belongs in CI, not at a
 * production boot).
 */

export interface MachineHash {
  hash: string
  /** Absolute paths of every source module bundled into this machine. */
  inputs: string[]
  /** Every package the machine's graph reaches (sorted, framework and
   *  builtins excluded), each a hash input: `name@version`, or `name@major`
   *  for a package the machine reaches only through its `events()` map. */
  packages: string[]
}

export interface HashMachinesOptions {
  /** The conventional machines directory. Kept for the stable ids of
   *  externalized `.stator` imports; siblings are bundled, not external. */
  machinesDir: string
}

const FRAMEWORK = '@statorjs/stator'

const OUTDIR = '/__stator_machine_hash__'

/** The esbuild options every hash shares: tree-shaken, folded, identifiers
 *  kept (see `hashMachines`), in memory. */
const MEASURE = {
  bundle: true,
  minifyWhitespace: true,
  minifySyntax: true,
  minifyIdentifiers: false,
  write: false,
  metafile: true,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  outdir: OUTDIR,
  entryNames: '[dir]/[name]',
  legalComments: 'none',
  sourcemap: false,
  logLevel: 'silent',
} as const satisfies BuildOptions

// ── Engine hash ──────────────────────────────────────────────────────────────

/** The package's `src/` directory — the engine closure is measured from the
 *  installed framework's own files (the package ships raw TS). Resolved
 *  lazily: this module is loaded wherever the hydration policy is, including
 *  test environments where `import.meta.url` is not a `file:` URL. */
function srcRoot(): string {
  return realpathSafe(fileURLToPath(new URL('../', import.meta.url)))
}

/** Entry points of the engine closure: their whole export surface counts,
 *  because app code or the HTTP layer calls into it. */
const ENGINE_ENTRIES = [
  'engine/index.ts',
  'server/define-machine.ts',
  'server/session-runtime.ts',
  'server/machine-store.ts',
  'server/effects.ts',
  'server/timers.ts',
  'server/snapshot-policy.ts',
  'server/shared-dispatch.ts',
]

/** The actor host: modules bundled into the engine hash when the closure
 *  reaches them (tree-shaken to what the entries use). Anything else under
 *  `src/` that the closure reaches is cut. */
const ENGINE_HOST = new Set([
  ...ENGINE_ENTRIES,
  'server/shared-store.ts',
  'server/dispatch-context.ts',
  'server/instance-proxy.ts',
  'server/machine-hash.ts',
  'server/reads-helpers.ts',
  'server/session-lock.ts',
  'server/session.ts',
  'server/store.ts',
])

/** Under `engine/` but not execution: `describeMachine` is the inspector's
 *  def→data walk. Cut, so an inspection change does not reset sessions. */
const ENGINE_CUT = new Set(['engine/describe.ts', 'engine/flow.ts'])

export interface EngineHash {
  hash: string
  /** Modules bundled into the measurement, relative to the package's `src/`. */
  inputs: string[]
  /** Modules the closure reached but did not bundle (plumbing), same form. */
  cut: string[]
}

let engine: Promise<EngineHash> | undefined

/** The digest of the engine and actor host, computed once per process from
 *  the installed framework's files. An input to every machine hash. */
export function engineHash(): Promise<EngineHash> {
  engine ??= computeEngineHash()
  return engine
}

async function computeEngineHash(): Promise<EngineHash> {
  const root = srcRoot()
  const rel = (abs: string): string => relative(root, abs).replace(/\\/g, '/')
  const isBundled = (r: string): boolean =>
    (r.startsWith('engine/') && !ENGINE_CUT.has(r)) || ENGINE_HOST.has(r)
  const cwd = process.cwd()
  const cut = new Set<string>()
  const result = await build({
    ...MEASURE,
    entryPoints: ENGINE_ENTRIES.map((e) => join(root, e)),
    absWorkingDir: cwd,
    // Measured on its own terms: the app's tsconfig must not shape the
    // framework's bytes, or a tsconfig edit would reset every session.
    tsconfigRaw: {},
    plugins: [
      {
        name: 'stator-engine-hash-externals',
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) => {
            if (args.kind === 'entry-point') return null
            if (!args.path.startsWith('.') && !isAbsolute(args.path)) {
              return { path: args.path, external: true }
            }
            const abs = realpathSafe(resolve(args.resolveDir, args.path))
            const r = rel(abs)
            if (r.startsWith('..') || isBundled(r)) return null
            cut.add(r)
            return { path: `stator:${r}`, external: true }
          })
        },
      },
    ],
  }).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`stator: cannot hash the engine closure — ${msg}`)
  })
  const digest = createHash('sha256')
  for (const file of [...result.outputFiles].sort((a, b) => a.path.localeCompare(b.path))) {
    digest.update(file.contents).update('\0')
  }
  digest.update(esbuildVersion)
  const inputs = Object.keys(result.metafile.inputs)
    .map((k) => rel(realpathSafe(resolve(cwd, k))))
    .filter((r) => isBundled(r))
    .sort()
  return { hash: digest.digest('hex'), inputs, cut: [...cut].sort() }
}

function realpathSafe(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

// ── Machine hashes ───────────────────────────────────────────────────────────

/** Marker on our own `build.resolve` calls so the plugin lets esbuild answer
 *  them instead of re-entering itself. */
const OWN_RESOLVE = { statorMachineHash: true }

/** The two bundles compared to learn which packages a machine reaches only
 *  through its event maps: the machine as written, and with the argument of
 *  every `events()` call taken out. Both treat a package as free of side
 *  effects, so that an import left with nothing using it is dropped; the
 *  comparison is of like with like, and an import kept for its side effects
 *  alone is absent from both. Neither is what the hash digests. */
const PLAIN = 'stator-plain'
const STRIPPED = 'stator-stripped'
const COMPARED = new Set([PLAIN, STRIPPED])
const CODE = /\.(ts|mts|cts|tsx|js|mjs|cjs|jsx)$/

/** `valibot@1.6.2` → `valibot@1`; `pkg@0.4.1` → `pkg@0.4`. Below 1.0 a minor
 *  is where semantic versioning puts a breaking change. */
function majorOf(id: string): string {
  const at = id.lastIndexOf('@')
  const [major = '0', minor = '0'] = id.slice(at + 1).split('.')
  return `${id.slice(0, at)}@${major === '0' ? `0.${minor}` : major}`
}

/** Hash every machine file in one esbuild pass. Throws if any closure cannot
 *  be bundled — the error names the machine. */
export async function hashMachines(
  files: readonly string[],
  opts: HashMachinesOptions,
): Promise<Map<string, MachineHash>> {
  const out = new Map<string, MachineHash>()
  if (files.length === 0) return out
  // esbuild reports real paths (macOS: /var → /private/var); key everything by
  // realpath and hand results back under the caller's own spelling.
  const real = (p: string): string => {
    try {
      return realpathSync(p)
    } catch {
      return resolve(p)
    }
  }
  const machinesDir = real(opts.machinesDir)
  const wanted = new Map(files.map((f) => [real(f), f]))
  const cwd = process.cwd()
  // Every external package import seen during the build, keyed by
  // importer + specifier (the same specifier can resolve to different versions
  // from different directories): its `name@version`, or null when unversioned.
  const packageIds = new Map<string, string | null>()
  const packageIdCache = new Map<string, string | null>()

  // The framework's contribution, computed once per process; measured in
  // parallel with the machines.
  const enginePending = engineHash()
  // Loaded here, not at the top: the rewrite parses with TypeScript, which a
  // server that starts from a build's recorded hashes never needs.
  const { stripEventMaps } = await import('../build/machines.ts')
  const entries = [...wanted.keys()]
  const result = await build({
    // Strip whitespace and fold syntax, but do NOT rename identifiers: esbuild
    // allocates minified names across the whole module set, so a dead export
    // in an imported module can shift the names in the bundle — and the hash
    // would move for code that never runs. Keeping source identifiers makes the
    // output a function of the reachable code only.
    ...MEASURE,
    // Each machine twice: as written, and with its event maps taken out.
    entryPoints: entries.flatMap((file, i) => [
      { in: file, out: `full/${i}` },
      { in: `${PLAIN}:${file}`, out: `plain/${i}` },
      { in: `${STRIPPED}:${file}`, out: `stripped/${i}` },
    ]),
    absWorkingDir: cwd,
    plugins: [
      {
        name: 'stator-machine-hash-externals',
        setup(b) {
          for (const namespace of COMPARED) {
            b.onLoad({ filter: /.*/, namespace }, async (args) => ({
              contents:
                namespace === STRIPPED && CODE.test(args.path)
                  ? stripEventMaps(readFileSync(args.path, 'utf8'), args.path)
                  : readFileSync(args.path),
              loader: 'default',
              resolveDir: dirname(args.path),
            }))
          }
          b.onResolve({ filter: /.*/ }, async (args) => {
            if (args.kind === 'entry-point') {
              const namespace = [...COMPARED].find((ns) => args.path.startsWith(`${ns}:`))
              return namespace ? { path: args.path.slice(namespace.length + 1), namespace } : null
            }
            if (args.pluginData === OWN_RESOLVE) return null
            // A module of a comparison bundle keeps its imports in that bundle.
            const compared = COMPARED.has(args.namespace) ? args.namespace : undefined
            if (!args.path.startsWith('.') && !isAbsolute(args.path)) {
              // Bare specifier. The framework and builtins are external
              // outright; everything else is resolved before it is judged.
              if (isBuiltin(args.path) || packageNameOf(args.path) === FRAMEWORK) {
                return { path: args.path, external: true }
              }
              const r = await b.resolve(args.path, {
                kind: args.kind,
                importer: args.importer,
                resolveDir: args.resolveDir,
                pluginData: OWN_RESOLVE,
              })
              if (r.errors.length > 0 || r.external || !r.path) {
                return { path: args.path, external: true }
              }
              const resolved = real(r.path)
              if (!/[\\/]node_modules[\\/]/.test(resolved)) {
                // App code behind an alias, or a workspace link: part of the
                // closure, hashed by content.
                return compared ? { path: resolved, namespace: compared } : { path: resolved }
              }
              packageIds.set(
                externalKey(real(args.importer), args.path),
                packageIdAbove(resolved, packageIdCache),
              )
              return compared
                ? { path: args.path, external: true, sideEffects: false }
                : { path: args.path, external: true }
            }
            const abs = real(resolve(args.resolveDir, args.path))
            // Externals keep their specifier in the bundle, so give a template a
            // STABLE id (relative to machinesDir), never an absolute path — or the
            // hash would change with the checkout directory.
            if (abs.endsWith('.stator')) {
              return {
                path: `stator:${relative(machinesDir, abs).replace(/\\/g, '/')}`,
                external: true,
              }
            }
            if (!compared) return null
            const r = await b.resolve(args.path, {
              kind: args.kind,
              resolveDir: args.resolveDir,
              pluginData: OWN_RESOLVE,
            })
            if (r.errors.length > 0 || !r.path) return { errors: r.errors }
            return { path: real(r.path), namespace: compared }
          })
        },
      },
    ],
  }).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`stator: cannot hash machine closure — ${msg}`)
  })
  const engine = await enginePending

  // The packages each bundle still imports once tree-shaken, by entry index.
  const outputs = new Map<
    string,
    { contents: Uint8Array; packages: Set<string>; entryPoint: string }
  >()
  for (const file of result.outputFiles) {
    const key = relative(cwd, file.path).replace(/\\/g, '/')
    const meta = result.metafile.outputs[key]
    if (!meta?.entryPoint) continue
    const slot = /(full|plain|stripped)[\\/](\d+)\.js$/.exec(file.path)
    if (!slot) continue
    outputs.set(`${slot[1]}/${slot[2]}`, {
      contents: file.contents,
      entryPoint: meta.entryPoint,
      packages: new Set(meta.imports.filter((i) => i.external).map((i) => packageNameOf(i.path))),
    })
  }

  for (const [i, realEntry] of entries.entries()) {
    const full = outputs.get(`full/${i}`)
    const plain = outputs.get(`plain/${i}`)
    const stripped = outputs.get(`stripped/${i}`)
    const entry = wanted.get(realEntry)
    if (!full || !plain || !stripped || entry === undefined) continue
    const file = { contents: full.contents }
    const meta = { entryPoint: full.entryPoint }
    // In the bundle as written, gone with the maps out: reached through a
    // schema and nothing else.
    const mapOnly = new Set([...plain.packages].filter((name) => !stripped.packages.has(name)))
    // The closure comes from the resolved import GRAPH (`metafile.inputs`),
    // not from `outputs[*].inputs` — that lists only modules that contributed
    // bytes, and a module whose only used export is a constant the minifier
    // inlined contributes none while still being code the machine depends on.
    const graph = walkGraph(meta.entryPoint, result.metafile.inputs, cwd, real)
    const packages = [
      ...new Set(
        graph.externals
          .map((e) => packageIds.get(externalKey(e.importer, e.path)))
          .filter((id): id is string => typeof id === 'string')
          .map((id) => (mapOnly.has(id.slice(0, id.lastIndexOf('@'))) ? majorOf(id) : id)),
      ),
    ].sort()
    const digest = createHash('sha256')
      .update(file.contents)
      .update('\0')
      .update(engine.hash)
      .update('\0')
      .update(esbuildVersion)
    // Appended only when there is something to append, so a machine that
    // reaches no package keeps the digest it had before packages counted.
    if (packages.length > 0) digest.update('\0').update(packages.join('\n'))
    out.set(entry, { hash: digest.digest('hex'), inputs: graph.inputs, packages })
  }
  for (const f of files) {
    if (!out.has(f)) throw new Error(`stator: no bundle produced for machine ${f}`)
  }
  return out
}

function externalKey(importer: string, specifier: string): string {
  return `${importer}\0${specifier}`
}

/** `@scope/name/sub` → `@scope/name`; `name/sub` → `name`. */
function packageNameOf(specifier: string): string {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!
}

/** `name@version` from the nearest named `package.json` above a resolved
 *  module file, or null. pnpm's real paths sit under
 *  `.pnpm/<name>@<version>…/node_modules/<name>/`, so the first named manifest
 *  up the tree is the package's own, never the app's. */
function packageIdAbove(file: string, cache: Map<string, string | null>): string | null {
  let dir = dirname(file)
  const visited: string[] = []
  let found: string | null = null
  while (true) {
    const hit = cache.get(dir)
    if (hit !== undefined) {
      found = hit
      break
    }
    visited.push(dir)
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) {
      try {
        const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as {
          name?: unknown
          version?: unknown
        }
        if (typeof pkg.name === 'string' && pkg.name !== '') {
          found = `${pkg.name}@${typeof pkg.version === 'string' ? pkg.version : '0'}`
          break
        }
      } catch {
        // An unreadable manifest is not this package's; keep walking.
      }
    }
    const parent = dirname(dir)
    if (parent === dir || !/[\\/]node_modules[\\/]/.test(`${parent}/`)) {
      // Left the node_modules tree without a named manifest.
      break
    }
    dir = parent
  }
  for (const d of visited) cache.set(d, found)
  return found
}

interface Graph {
  inputs: string[]
  externals: Array<{ importer: string; path: string }>
}

function walkGraph(
  entryKey: string,
  inputs: Record<string, { imports: Array<{ path: string; external?: boolean }> }>,
  cwd: string,
  real: (p: string) => string,
): Graph {
  const seen = new Set<string>()
  const externals: Graph['externals'] = []
  const stack = [entryKey]
  while (stack.length) {
    const key = stack.pop()!
    if (seen.has(key)) continue
    seen.add(key)
    for (const imp of inputs[key]?.imports ?? []) {
      if (imp.external) externals.push({ importer: real(resolve(cwd, key)), path: imp.path })
      else stack.push(imp.path)
    }
  }
  return { inputs: [...seen].map((k) => resolve(cwd, k)), externals }
}

// ── Def registry ─────────────────────────────────────────────────────────────
// Discovery attaches each def's hash here; hydration reads it. A WeakMap keyed
// by the def object keeps the def type untouched and needs no plumbing —
// whoever has the def has the hash.
const hashes = new WeakMap<AnyMachineDef, { hash: string; inputs: readonly string[] }>()

export function setCodeHash(
  def: AnyMachineDef,
  hash: string,
  inputs: readonly string[] = [],
): void {
  hashes.set(def, { hash, inputs })
}

export function codeHashOf(def: AnyMachineDef): string | undefined {
  return hashes.get(def)?.hash
}

/** Absolute paths of the modules in the def's hashed closure (empty when the
 *  hash came from a manifest). The dev servers use it to decide whether an
 *  edit touches a machine at all. */
export function codeInputsOf(def: AnyMachineDef): readonly string[] {
  return hashes.get(def)?.inputs ?? []
}
