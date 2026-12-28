import { readdir } from 'node:fs/promises'
import { basename, dirname, extname, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ModuleLoader } from './discovery.ts'
import { dataFileExtensions } from './query-route.ts'
import {
  type ApiRouteDefinition,
  isStatorApiRoute,
  isStatorQueryRoute,
  isStatorRoute,
  type QueryRouteDefinition,
  type RouteDefinition,
} from './routing.ts'

const nativeLoader: ModuleLoader = (file) => import(pathToFileURL(file).href)

/** HTTP methods a route file may export. GET goes through `defineRoute`
 *  (page rendering) or `defineDataRoute` (data route; also the deprecated
 *  `defineApiRoute({ method: 'GET' })`); the rest go through
 *  `defineApiRoute` (command handlers). */
export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export type HttpMethod = (typeof HTTP_METHODS)[number]

export interface DiscoveredRoute {
  /** Hono-shaped URL pattern. Path params are `:name`. */
  urlPath: string
  /** Names of path parameters in the order they appear in `urlPath`.
   *  Empty for static routes. */
  paramNames: string[]
  filePath: string
  /** The file that contributes GET, when a page and a command file merged
   *  into one route. What the page can render is read from this one. */
  getFilePath?: string
  /** GET route: a page (defineRoute) or a data route (defineDataRoute, or
   *  the deprecated defineApiRoute with method: 'GET'), discriminated by
   *  brand. At most one. */
  GET?: RouteDefinition | QueryRouteDefinition
  /** API routes by method. */
  POST?: ApiRouteDefinition
  PUT?: ApiRouteDefinition
  PATCH?: ApiRouteDefinition
  DELETE?: ApiRouteDefinition
  /** True for a `404.stator`/`404.ts` file — sugar for a `[...name]`
   *  catch-all (same synthesized pattern, same matcher), except
   *  `sortRoutes` forces it to the absolute lowest priority: below even a
   *  real `[...name]` at the same depth. It's the last resort, only ever
   *  reached once nothing else — including a genuine catch-all a request
   *  matched first — could actually serve the request (a 404 cascades by
   *  default; see the GET dispatch loop in http.ts). */
  isNotFoundFallback?: boolean
  /** The status this file is the page for: `403.stator` is 403. A page that
   *  answers with that status is shown this one in its place. Set for every
   *  file named for a status from 400 to 599, `404` included. The others are
   *  never matched against a request's path as `404` is: they are shown only
   *  for a response. */
  statusPage?: number
}

/**
 * Walk the routes directory recursively and build URL patterns from file
 * paths. Conventions:
 *
 *   - `routes/foo.ts`           → `/foo`
 *   - `routes/foo/index.ts`     → `/foo`
 *   - `routes/foo/[id].ts`      → `/foo/:id`   (path param `id`)
 *   - `routes/[a]/[b].ts`       → `/:a/:b`
 *   - `routes/foo/[...rest].ts` → `/foo/*rest` (catch-all: terminal, matches
 *     zero+ segments, param is the raw remainder incl. slashes)
 *   - `routes/foo/404.ts`       → sugar for `routes/foo/[...___].ts` — a
 *     catch-all without needing to know the bracket-rest convention, EXCEPT
 *     `sortRoutes` also forces it to the absolute lowest match priority,
 *     below even a real `[...rest]` at the same depth — see
 *     `DiscoveredRoute.isNotFoundFallback`.
 *
 * Files may export any combination of `GET`/`POST`/`PUT`/`PATCH`/`DELETE`.
 * GET is a `defineRoute` (page renderer) or a `defineDataRoute` (data route;
 * the deprecated `defineApiRoute({ method: 'GET' })` builds the same thing);
 * the others are `defineApiRoute` commands.
 *
 * Every file under the routes directory is a route. One that exports nothing
 * under an HTTP-method name stops the app starting, because the likely cause
 * is a forgotten or misspelled export, which would otherwise be a 404 with no
 * explanation. A file or directory whose name starts with `_` is the way out:
 * it is never loaded and never a route, for the rare helper that has to sit
 * beside the routes it serves. A file that exports a method name with the
 * wrong constructor is an error too.
 */
export async function discoverRoutes(
  dir: string,
  load: ModuleLoader = nativeLoader,
): Promise<DiscoveredRoute[]> {
  const absDir = resolve(dir)
  const files = await walkRouteFiles(absDir)
  const routes: DiscoveredRoute[] = []

  for (const filePath of files) {
    const mod = await load(filePath)

    // GET is a page (defineRoute) or a data route (defineDataRoute, or the
    // deprecated defineApiRoute with method: 'GET'); POST/PUT/PATCH/DELETE
    // are command API routes.
    const get =
      isStatorRoute(mod.GET) || isStatorQueryRoute(mod.GET)
        ? (mod.GET as RouteDefinition | QueryRouteDefinition)
        : undefined
    const post = isStatorApiRoute(mod.POST) ? (mod.POST as ApiRouteDefinition) : undefined
    const put = isStatorApiRoute(mod.PUT) ? (mod.PUT as ApiRouteDefinition) : undefined
    const patch = isStatorApiRoute(mod.PATCH) ? (mod.PATCH as ApiRouteDefinition) : undefined
    const del = isStatorApiRoute(mod.DELETE) ? (mod.DELETE as ApiRouteDefinition) : undefined

    // Catch the easy mistake: GET defined with `defineApiRoute`, or a
    // mutation method defined with `defineRoute`. Throw with a clear hint.
    // These run BEFORE the not-a-route skip below: a file whose only export
    // is a mis-constructed method name must error, not vanish as a utility.
    if (mod.GET && !get) {
      throw new Error(
        isStatorApiRoute(mod.GET)
          ? `stator: ${filePath} exports GET as a command route (defineApiRoute), which only ` +
              `answers POST, PUT, PATCH or DELETE. A GET is a page (defineRoute) or a data route ` +
              `(defineDataRoute({ … }), or the deprecated defineApiRoute({ method: 'GET' })).`
          : `stator: ${filePath} exports GET but it is neither a page (defineRoute) nor a ` +
              `data route (defineDataRoute({ … })).`,
      )
    }
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      if (!mod[m]) continue
      if (isStatorQueryRoute(mod[m])) {
        throw new Error(
          `stator: ${filePath} exports ${m} as a data route, which only answers GET. ` +
            `Export it as GET, or make the ${m} a command route with defineApiRoute().`,
        )
      }
      if (!isStatorApiRoute(mod[m])) {
        throw new Error(
          `stator: ${filePath} exports ${m} but it is not a defineApiRoute. ` +
            `${m} handlers must be created with defineApiRoute(); defineRoute() is GET-only.`,
        )
      }
    }

    if (!get && !post && !put && !patch && !del) {
      // An extension-named file (feed.xml.ts) is unambiguously a route file —
      // exporting nothing route-shaped from one is a mistake, not a utility.
      const secondExt = extname(basename(filePath, extname(filePath))).slice(1)
      if (dataFileExtensions.has(secondExt)) {
        throw new Error(
          `stator: ${filePath} is named like a data route (.${secondExt}${extname(filePath)}) ` +
            `but exports no route. Export GET = defineDataRoute({ … }) or rename the file.`,
        )
      }
      throw new Error(
        `stator: ${filePath} is under routes/ and exports no route. A page is a .stator ` +
          'file, and a .ts file exports GET, POST, PUT, PATCH or DELETE (check the spelling). ' +
          'If it is not meant to be a route, move it out of routes/, to templates/ or lib/, ' +
          'or start its name with an underscore, which routes/ ignores.',
      )
    }

    const { urlPath, paramNames, isNotFoundFallback, statusPage } = filePathToRoute(
      absDir,
      filePath,
    )
    if (statusPage && !get) {
      throw new Error(
        `stator: ${filePath} is the page for status ${statusPage} and exports no GET. ` +
          'A file named for a status is shown when a page answers with it, so it is a ' +
          '.stator page or a .ts file that exports GET.',
      )
    }
    routes.push({
      urlPath,
      paramNames,
      filePath,
      ...(get ? { getFilePath: filePath } : {}),
      ...(isNotFoundFallback ? { isNotFoundFallback } : {}),
      ...(statusPage ? { statusPage } : {}),
      GET: get,
      POST: post,
      PUT: put,
      PATCH: patch,
      DELETE: del,
    })
  }

  return sortRoutes(mergeByUrlPath(routes))
}

/**
 * Merge routes that resolve to the same URL pattern (e.g. `about.stator`
 * contributing GET and `about.ts` contributing POST). Same method on two files
 * for one URL is a hard error.
 */
function mergeByUrlPath(routes: DiscoveredRoute[]): DiscoveredRoute[] {
  const byPath = new Map<string, DiscoveredRoute>()
  for (const r of routes) {
    const existing = byPath.get(r.urlPath)
    if (!existing) {
      byPath.set(r.urlPath, r)
      continue
    }
    for (const m of HTTP_METHODS) {
      if (r[m] === undefined) continue
      if (existing[m] !== undefined) {
        throw new Error(
          `stator: two files define ${m} for "${r.urlPath}" ` +
            `(${existing.filePath} and ${r.filePath}). A URL may have at most one handler per method.`,
        )
      }
      ;(existing as unknown as Record<string, unknown>)[m] = r[m]
      if (m === 'GET') existing.getFilePath = r.getFilePath
    }
  }
  return [...byPath.values()]
}

/**
 * Sort routes most-specific-first (Astro's model). At match time the first
 * matcher that matches wins, so order encodes priority:
 *   - a `404.stator`/`404.ts` file (`isNotFoundFallback`) ranks absolute
 *     last, below even a real `[...name]` at the same depth — it's the
 *     final resort, only reached once nothing else (a genuine catch-all
 *     included) could serve the request
 *   - routes without a rest/catch-all segment rank before those with one
 *   - per segment, left to right: static (0) > suffixed param `:id.json` (1)
 *     > bare param (2) > rest (3) — a suffixed param outranks a bare one so
 *     `/p/:id.json` wins `/p/abc.json` before `/p/:id` can swallow it
 *   - more segments before fewer
 *   - ties alphabetically by urlPath
 */
export function sortRoutes(routes: DiscoveredRoute[]): DiscoveredRoute[] {
  const kinds = (urlPath: string): number[] =>
    urlPath
      .split('/')
      .filter(Boolean)
      .map((seg) =>
        seg.startsWith('*') ? 3 : seg.startsWith(':') ? (seg.includes('.') ? 1 : 2) : 0,
      )

  return [...routes].sort((a, b) => {
    const aFallback = !!a.isNotFoundFallback || !!a.statusPage
    const bFallback = !!b.isNotFoundFallback || !!b.statusPage
    if (aFallback !== bFallback) return aFallback ? 1 : -1 // status pages always last

    const ka = kinds(a.urlPath)
    const kb = kinds(b.urlPath)
    const aRest = ka.includes(3)
    const bRest = kb.includes(3)
    if (aRest !== bRest) return aRest ? 1 : -1 // no-rest first
    const len = Math.min(ka.length, kb.length)
    for (let i = 0; i < len; i++) {
      if (ka[i] !== kb[i]) return ka[i]! - kb[i]! // lower kind = more specific
    }
    if (ka.length !== kb.length) return kb.length - ka.length // more segments first
    return a.urlPath < b.urlPath ? -1 : a.urlPath > b.urlPath ? 1 : 0
  })
}

/** What the build names a component's browser entry, beside `x.stator.ts`. */
const CLIENT_ENTRY_SUFFIX = '.stator.client.ts'

async function walkRouteFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  // A missing routes dir means "no routes yet", not an error.
  const entries = await readdir(dir, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return []
    throw e
  })
  for (const e of entries) {
    // A name that starts with `_` is not a route and is not loaded.
    if (e.name.startsWith('_')) continue
    const full = resolve(dir, e.name)
    if (e.isDirectory()) {
      out.push(...(await walkRouteFiles(full)))
      continue
    }
    if (!e.isFile()) continue
    const ext = extname(e.name)
    // `.stator` route pages compile (via the loader) to a module exporting GET;
    // `.ts`/`.js` carry API handlers (and merge with a same-named page).
    if (ext !== '.ts' && ext !== '.js' && ext !== '.stator') continue
    // A page's browser entry, `x.stator.client.ts`, defines custom elements
    // at top level and cannot be imported in Node. Never a route.
    if (e.name.endsWith(CLIENT_ENTRY_SUFFIX) || e.name.endsWith('.d.ts')) continue
    out.push(full)
  }
  return out
}

/**
 * Turn an absolute file path inside the routes dir into a `/foo/:bar` URL
 * pattern plus the list of param names extracted from `[brackets]`.
 */
export function filePathToRoute(
  absDir: string,
  filePath: string,
): { urlPath: string; paramNames: string[]; isNotFoundFallback: boolean; statusPage?: number } {
  const ext = extname(filePath)
  const rel = relative(absDir, filePath)
  const dirSegments = dirname(rel)
    .split(sep)
    .filter((s) => s && s !== '.')
  // Strip a residual `.stator` too: production builds compile route pages to
  // sibling `<name>.stator.ts` files, which must map to the same URL as the
  // `<name>.stator` source did in dev.
  const fileBase = basename(rel, ext).replace(/\.stator$/, '')
  // `404` is sugar for a synthesized `[...name]` at this exact position —
  // reuses the rest-segment branch below verbatim, so it gets the same
  // matcher/regex a real catch-all would. `sortRoutes` is what actually
  // forces it below a real `[...name]` at the same depth; this alone would
  // just be an ordinary (if oddly-named) catch-all.
  const isNotFoundFallback = fileBase === '404'
  // A file named for any other status from 400 to 599 covers the same
  // subtree, for a page under it that answers with that status.
  const statusPage = /^[45]\d\d$/.test(fileBase) ? Number(fileBase) : undefined
  const segments =
    fileBase === 'index'
      ? dirSegments
      : [
          ...dirSegments,
          isNotFoundFallback
            ? '[...__stator_notfound__]'
            : statusPage
              ? `[...__stator_status_${statusPage}__]`
              : fileBase,
        ]

  if (segments.length === 0) return { urlPath: '/', paramNames: [], isNotFoundFallback }

  const paramNames: string[] = []
  const urlSegments = segments.map((seg) => {
    // Rest / catch-all: `[...name]` → `*name` (matches zero or more segments).
    const rest = seg.match(/^\[\.\.\.(.+)\]$/)
    if (rest) {
      const name = rest[1]!
      paramNames.push(name)
      return `*${name}`
    }
    // Param, optionally with a literal extension suffix: `[id].json` →
    // `:id.json` (param `id`; the URL literally ends in `.json`). This is the
    // data-route extension convention composing with dynamic segments — the
    // suffix stays out of the captured value at match time.
    const m = seg.match(/^\[([^\]]+)\](\.[\w.]+)?$/)
    if (m) {
      const name = m[1]!
      if (name.startsWith('...')) {
        throw new Error(
          `stator: rest segment [${name}]${m[2] ?? ''} cannot carry an extension suffix — ` +
            `a rest param spans whole segments.`,
        )
      }
      paramNames.push(name)
      return `:${name}${m[2] ?? ''}`
    }
    return seg
  })

  return {
    urlPath: `/${urlSegments.join('/')}`,
    paramNames,
    isNotFoundFallback,
    ...(statusPage ? { statusPage } : {}),
  }
}
