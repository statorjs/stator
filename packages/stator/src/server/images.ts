import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'

/**
 * Framework image serving. Mounted only
 * when `stator.config.ts` declares `images: { dir }`; an unconfigured app has
 * no routes here and never loads a transformer.
 *
 * The contract: the URL's **extension is the
 * delivery format** (request `x.webp` of a stored `x.jpg` and the endpoint
 * converts — it never lies about an extension; there is no Accept-header or
 * user-agent negotiation, ever), `?w=` resizes to an allowlisted width, and
 * `?w=&h=` cover-crops to an exact box — BOTH dimensions must come from the
 * allowlist, so the variant space stays bounded (widths² at worst, never an
 * open crop parameter). A width off the allowlist is not an error: it
 * redirects to the next rung up, or to the original past the top rung, so
 * no new variant ever exists for it. Variants cache on disk beside the originals
 * (`.variants/`), regenerated when the original is newer. GIFs serve as
 * originals only — animation does not survive naive resizing.
 */

/**
 * The transformer seam: pure bytes-in/bytes-out, so the default (sharp) is
 * swappable for another library. The framework owns everything around it —
 * path resolution, the disk cache, conditional GET — adapters only transform.
 */
export interface ImageTransformer {
  /** Intrinsic dimensions. Called at WRITE time by app upload handlers (via
   *  `probeImage`), never during a render — dimensions are data, not IO. */
  probe(bytes: Uint8Array): Promise<{ width: number | null; height: number | null }>
  /** Resize (optional) and/or re-encode to `format`. Width alone never
   *  enlarges; width+height is an exact cover-cropped box (art direction
   *  needs predictable geometry, so enlargement is allowed there). */
  transform(
    input: Uint8Array,
    opts: { width?: number; height?: number; format: 'jpeg' | 'png' | 'webp' | 'avif' },
  ): Promise<Uint8Array>
}

/** Impl #1: sharp, imported lazily so image-free processes never load it.
 *  `threads` caps the libvips worker pool (process-global — libvips has one
 *  pool). sharp's default is the REPORTED core count, which on a shared-cpu
 *  host is the physical machine's (8+ on Fly shared-cpu-1x) — every encode
 *  then fans out that many threads' worth of encoder buffers and CPU demand
 *  on a fractional vCPU. A big AVIF encode under that fan-out is what
 *  swap-thrashed a 512MB host into a lockup. 0 = leave sharp's default. */
export function sharpTransformer(threads = 0): ImageTransformer {
  const load = async () => {
    const { default: sharp } = await import('sharp')
    if (threads > 0) sharp.concurrency(threads)
    return sharp
  }
  return {
    async probe(bytes) {
      const sharp = await load()
      const meta = await sharp(bytes).metadata()
      // Report DISPLAY dimensions: EXIF orientations 5-8 transpose the
      // raster, and these dims feed width/height attributes (the CLS box)
      // for pixels that transform() serves upright — raw stored dims would
      // reserve a sideways box for every portrait phone photo.
      const swap = (meta.orientation ?? 1) >= 5
      return {
        width: (swap ? meta.height : meta.width) ?? null,
        height: (swap ? meta.width : meta.height) ?? null,
      }
    },
    async transform(input, opts) {
      const sharp = await load()
      // rotate() with no args bakes the EXIF orientation into the pixels
      // (and re-encoding drops the tag) — without it every variant of a
      // portrait phone photo comes out sideways, because encoders write the
      // raster as stored and the orientation tag is what dies in transit.
      let pipeline = sharp(input).rotate()
      if (opts.width !== undefined && opts.height !== undefined) {
        pipeline = pipeline.resize({ width: opts.width, height: opts.height, fit: 'cover' })
      } else if (opts.width !== undefined) {
        pipeline = pipeline.resize({ width: opts.width, withoutEnlargement: true })
      }
      // AVIF effort 2 (sharp's default is 4): the encoder's CPU/density
      // trade, NOT a visual-quality knob. On-demand serving means a real
      // visitor is waiting on the first encode — measured 16s at effort 4 on
      // a shared-cpu host vs a few seconds at 2, for files a few percent
      // larger. A build step would choose density; an on-demand endpoint
      // chooses the visitor.
      const encoded =
        opts.format === 'avif' ? pipeline.avif({ effort: 2 }) : pipeline.toFormat(opts.format)
      return new Uint8Array(await encoded.toBuffer())
    },
  }
}

export const DEFAULT_IMAGE_WIDTHS = [400, 800, 1200, 1600]

/** Crop aspect allowlist (width/height): square, the photographic landscape
 *  trio, and their portrait duals. A crop `?w=&h=` is valid iff `w` is an
 *  allowlisted width AND `h === round(w / a)` for an allowlisted aspect — the
 *  variant space stays finite (|widths| x |aspects|) while the aspects people
 *  actually shoot in (16:9, 3:2, 4:3) all work. */
export const DEFAULT_IMAGE_ASPECT_RATIOS = [1, 4 / 3, 3 / 2, 16 / 9, 3 / 4, 2 / 3, 9 / 16]

/** What the render side needs to emit URLs the endpoint will accept — carried
 *  on the render state so `<Image>`/`<Picture>` can't drift from config. */
export interface ImagesRenderInfo {
  widths: number[]
  aspectRatios: number[]
}

export const IMAGE_CONTENT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  svg: 'image/svg+xml',
}

const TRANSCODE_TARGETS = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif'])

/** Originals-only formats: served verbatim, never a transcode SOURCE either.
 *  GIF because animation doesn't survive naive resizing; SVG because it's a
 *  vector document, not pixels — nothing to probe, resize, or rasterize
 *  (found via an imported favicon living in the media store, where an
 *  uploading admin legitimately puts it). */
const ORIGINAL_ONLY_SOURCES = new Set(['gif', 'svg'])

/** SVG is the one format that can execute script when navigated to directly
 *  (fine inside <img>/favicon contexts, which ignore scripts). Serve it like
 *  GitHub serves avatars: scripts and external loads neutralized, inline
 *  styles allowed, sniffing pinned. */
const SVG_SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
  'X-Content-Type-Options': 'nosniff',
}

/** Cold-cache stampede guard: N concurrent requests for the same missing
 *  variant share one encode instead of N. Keyed by cache path. */
const inflight = new Map<string, Promise<void>>()

/** sha1-16 of an original's bytes, memoized per path with `(size, mtime)` as
 *  the recompute key — mtime demoted from identity to cache hint, its correct
 *  role. Same shape and truncation as the query-route `revision()` ledger. */
const hashCache = new Map<string, { size: number; mtimeMs: number; hash: string }>()
function originalHash(full: string): string {
  const st = statSync(full)
  const hit = hashCache.get(full)
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.hash
  const hash = createHash('sha1').update(readFileSync(full)).digest('hex').slice(0, 16)
  hashCache.set(full, { size: st.size, mtimeMs: st.mtimeMs, hash })
  return hash
}

/** The freshness dial (a dial, not an immutable boolean, because
 *  over-caching has no server-side recovery). Defaults preserve the conservative revalidation contract;
 *  `staleWhileRevalidate` trades must-revalidate for background self-healing
 *  (SWR forbids what must-revalidate demands, so they never co-emit);
 *  `immutable` appends only on top of an explicit long maxAge. */
function cacheControlValue(config: ResolvedImagesConfig): string {
  const { maxAge, staleWhileRevalidate: swr, immutable } = config
  if (maxAge === 0 && swr === 0) return 'public, max-age=0, must-revalidate'
  let value = `public, max-age=${maxAge}`
  if (swr > 0) value += `, stale-while-revalidate=${swr}`
  if (immutable && maxAge > 0) value += ', immutable'
  return value
}

/** Global encode semaphore — DIFFERENT variants queue behind a small number
 *  of concurrent transforms. Without it, one cold-cache gallery page fans a
 *  dozen simultaneous sharp encodes (AVIF is memory-brutal) and OOM-kills a
 *  small host (a 512MB machine).
 *  Module-level on purpose: the resource being protected (CPU/memory) is
 *  process-wide, whatever app object serves the request. */
let activeTransforms = 0
const transformQueue: Array<() => void> = []
function acquireTransformSlot(limit: number): Promise<void> {
  return new Promise((resolve) => {
    if (activeTransforms < limit) {
      activeTransforms += 1
      resolve()
    } else {
      transformQueue.push(() => {
        activeTransforms += 1
        resolve()
      })
    }
  })
}
function releaseTransformSlot(): void {
  activeTransforms -= 1
  transformQueue.shift()?.()
}

export interface ResolvedImagesConfig {
  dir: string
  /** URL prefix (leading slash, no trailing). */
  path: string
  widths: number[]
  aspectRatios: number[]
  transformer: ImageTransformer
  /** Max concurrent encodes across ALL variants (default 2). */
  concurrency: number
  /** libvips worker threads per encode (default 0 = sharp's default). */
  threads: number
  /** Encode deadline per request (default 15000ms; 0 disables). Past it the
   *  response degrades to a 302 at the stored original — honest bytes now —
   *  while the encode keeps filling the cache for the next request. */
  encodeTimeoutMs: number
  /** Freshness lifetime in seconds (default 0 = revalidate every use). */
  maxAge: number
  /** Serve-stale window in seconds (default 0). >0 lets a cache render its
   *  copy instantly and revalidate in the background — bounded regret. */
  staleWhileRevalidate: number
  /** Append `immutable` to a long maxAge — the no-recovery marker; only for
   *  apps whose image URLs are write-once by construction. */
  immutable: boolean
}

export function resolveImagesConfig(config: {
  dir: string
  path?: string
  widths?: number[]
  aspectRatios?: number[]
  transformer?: ImageTransformer
  concurrency?: number
  threads?: number
  encodeTimeoutMs?: number
  maxAge?: number
  staleWhileRevalidate?: number
  immutable?: boolean
}): ResolvedImagesConfig {
  const dir = resolve(config.dir)
  const path = (config.path ?? `/${basename(dir)}`).replace(/\/$/, '')
  const threads = Math.max(0, config.threads ?? 0)
  return {
    dir,
    path: path.startsWith('/') ? path : `/${path}`,
    widths: config.widths ?? DEFAULT_IMAGE_WIDTHS,
    aspectRatios: config.aspectRatios ?? DEFAULT_IMAGE_ASPECT_RATIOS,
    transformer: config.transformer ?? sharpTransformer(threads),
    concurrency: Math.max(1, config.concurrency ?? 2),
    threads,
    encodeTimeoutMs: Math.max(0, config.encodeTimeoutMs ?? 15_000),
    maxAge: Math.max(0, config.maxAge ?? 0),
    staleWhileRevalidate: Math.max(0, config.staleWhileRevalidate ?? 0),
    immutable: config.immutable ?? false,
  }
}

/** Write-time probe for app upload handlers — the render never does this.
 *  Defaults to the sharp transformer; pass your configured one if you swapped
 *  it. Bytes plus an optional transformer is what an upload handler has in
 *  hand; apps don't hold the resolved config. */
export async function probeImage(
  bytes: Uint8Array,
  transformer: ImageTransformer = sharpTransformer(),
): Promise<{ width: number | null; height: number | null }> {
  return transformer.probe(bytes)
}

/** Find the stored original for a requested relative path, whatever its
 *  extension — containment-checked against the images dir. */
function resolveOriginal(
  config: ResolvedImagesConfig,
  rel: string,
): { full: string; ext: string } | null {
  const dot = rel.lastIndexOf('.')
  if (dot === -1) return null
  // No dotfile path segments: keeps the `.variants/` cache (and anything
  // hidden) unreachable through the endpoint — no variants-of-variants.
  if (rel.split('/').some((seg) => seg.startsWith('.'))) return null
  const base = rel.slice(0, dot)
  for (const ext of Object.keys(IMAGE_CONTENT_TYPES)) {
    const full = resolve(config.dir, `${base}.${ext}`)
    if (!full.startsWith(config.dir + sep)) return null
    if (existsSync(full)) return { full, ext }
  }
  return null
}

/** The rung that answers a requested width: the smallest allowlisted width
 *  that is at least `requested`, or `null` when it is past the top rung (the
 *  original answers). Shared by the endpoint and anything building URLs, so
 *  both round the same way. */
export function servedWidth(widths: readonly number[], requested: number): number | null {
  let rung: number | null = null
  for (const w of widths) if (w >= requested && (rung === null || w < rung)) rung = w
  return rung
}

/** What to tell a developer when a request named a width the endpoint
 *  redirects: the width asked for, the list, and what answered. `null` when
 *  the width is listed, absent or malformed. The dev server logs it once per
 *  width, so the template asking for an unlisted size gets found; production
 *  says nothing (the redirect is the answer, and a line per request would be
 *  noise anyone could cause). */
export function unlistedWidthNotice(
  widths: readonly number[],
  widthParam: string | undefined,
  crop: boolean,
): string | null {
  if (widthParam === undefined || !/^[1-9]\d*$/.test(widthParam)) return null
  const asked = Number(widthParam)
  const rung = servedWidth(widths, asked)
  if (rung === asked) return null
  const top = widths.length > 0 ? Math.max(...widths) : null
  const answer =
    rung !== null
      ? `w=${rung}, the next one up`
      : crop && top !== null
        ? `w=${top}, the largest (a crop never falls back to the original)`
        : 'the original, since it is past the largest'
  return (
    `an image was asked for at w=${asked}, which is not in images.widths ` +
    `(${widths.join(', ')}). It was redirected to ${answer}. ` +
    'Ask for a listed width to skip the redirect.'
  )
}

/** Redirect an off-allowlist size to the URL of the variant that answers it.
 *  Cacheable: a stale one still lands on a URL the endpoint resolves, because
 *  every width resolves. */
function canonicalRedirect(config: ResolvedImagesConfig, rel: string, query: string): Response {
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${imageLocation(config, rel)}${query}`,
      'Cache-Control': 'public, max-age=3600',
    },
  })
}

/** The URL path of an image under the endpoint. `rel` arrives decoded, and a
 *  `Location` built from it as-is breaks on anything that needed encoding: a
 *  non-Latin-1 character cannot go in a header at all, and a literal `%`
 *  makes the redirect target undecodable. Each segment is encoded again. */
function imageLocation(config: ResolvedImagesConfig, rel: string): string {
  return `${config.path}/${rel.split('/').map(encodeURIComponent).join('/')}`
}

/**
 * Serve one image request: `rel` is the path under the endpoint prefix,
 * `widthParam` the raw `?w=` value (undefined = original size). Returns a
 * complete `Response` — 200 with caching headers, 304 on a validator match,
 * 302 to the answering variant for an off-allowlist width, 400 for a
 * malformed size, 404 otherwise.
 */
export async function serveImage(
  config: ResolvedImagesConfig,
  rel: string,
  widthParam: string | undefined,
  heightParam: string | undefined,
  ifNoneMatch: string | null,
): Promise<Response> {
  // Only the canonical spelling (`400`, not `400.0`, `4e2` or `0x190`), so each
  // variant has one URL and one cache key at a CDN.
  const canonical = (v: string): number => (/^[1-9]\d*$/.test(v) ? Number(v) : Number.NaN)
  let width: number | undefined
  if (widthParam !== undefined) {
    width = canonical(widthParam)
    if (Number.isNaN(width)) {
      return new Response('w must be a positive integer', { status: 400 })
    }
  }
  // Set when the size asked for is not a listed variant: the query of the
  // variant that answers it ('' for the original).
  let redirectQuery: string | undefined
  let height: number | undefined
  if (heightParam !== undefined) {
    // A crop needs both axes, and its shape must be an allowlisted aspect —
    // the finite-variant DoS bound, |widths|x|aspects|.
    height = canonical(heightParam)
    const w = width
    const aspect =
      w === undefined ? undefined : config.aspectRatios.find((a) => height === Math.round(w / a))
    if (w === undefined || aspect === undefined) {
      return new Response('h requires w, and w/h must match an allowlisted aspect', { status: 400 })
    }
    // An unlisted crop width rounds up like a plain one, keeping its shape. A
    // crop is an exact box, so past the top rung it is the top rung's box:
    // the original cannot stand in for a crop.
    const rung = servedWidth(config.widths, w) ?? Math.max(...config.widths)
    if (!Number.isFinite(rung)) {
      return new Response('a crop needs at least one width in images.widths', { status: 400 })
    }
    if (rung !== w) redirectQuery = `?w=${rung}&h=${Math.round(rung / aspect)}`
  } else if (width !== undefined) {
    // An unlisted width is answered by the next rung up, and past the top
    // rung by the original — as a redirect to that variant's one URL, so the
    // caller gets pixels at least as large as asked while the variant space
    // (and a CDN's copy count) stays exactly the allowlist.
    const rung = servedWidth(config.widths, width)
    if (rung !== width) redirectQuery = rung === null ? '' : `?w=${rung}`
  }

  const dot = rel.lastIndexOf('.')
  const requestedExt = rel.slice(dot + 1).toLowerCase()
  const contentType = IMAGE_CONTENT_TYPES[requestedExt]
  if (!contentType) return new Response('not found', { status: 404 })

  const original = resolveOriginal(config, rel)
  if (!original) return new Response('not found', { status: 404 })

  // Only now: the redirect is cacheable, so it is given for an image that
  // exists and never for a path the endpoint would answer 404.
  if (redirectQuery !== undefined) return canonicalRedirect(config, rel, redirectQuery)

  // Content-hash validators. ETags are per-URL and the
  // transform params ARE the URL, so hash(original) is the complete entropy;
  // the params suffix on variants is labeling for humans, not identity. The
  // encoder is deliberately excluded (an upgrade must not mass-bust visually
  // identical pixels) — which breaks the byte-identity promise a strong ETag
  // makes, so variants carry WEAK validators; originals stay strong.
  let hash: string
  try {
    hash = originalHash(original.full)
  } catch {
    return new Response('not found', { status: 404 })
  }
  const sameFormat =
    IMAGE_CONTENT_TYPES[original.ext] === contentType && width === undefined && height === undefined
  const sizeLabel = `${width ?? 'orig'}${height !== undefined ? `x${height}` : ''}`
  const etag = sameFormat ? `"${hash}"` : `W/"${hash}-${sizeLabel}-${requestedExt}"`
  const headers = {
    'Content-Type': contentType,
    ETag: etag,
    'Cache-Control': cacheControlValue(config),
    ...(requestedExt === 'svg' ? SVG_SECURITY_HEADERS : undefined),
  }
  // Early 304 — validators derive from the ORIGINAL, so a match answers
  // before any encode work (or even a variant file) exists.
  const bare = etag.replace(/^W\//, '')
  if (ifNoneMatch?.split(',').some((t) => t.trim().replace(/^W\//, '') === bare)) {
    return new Response(null, { status: 304, headers })
  }

  let file: string
  if (sameFormat) {
    file = original.full
  } else {
    if (!TRANSCODE_TARGETS.has(requestedExt) || ORIGINAL_ONLY_SOURCES.has(original.ext)) {
      return new Response('not found', { status: 404 })
    }
    // The source-hash lives IN the cache filename: freshness is a pure
    // existence check — a changed original hashes to a different name and
    // simply misses. (Replaces mtime comparison, which mtime-preserving and
    // mtime-resetting copies each fooled in one direction. Stale-hash
    // siblings are identifiable garbage for a future `stator images gc`.)
    const cache = join(
      config.dir,
      '.variants',
      `${rel.slice(0, dot)}-${hash.slice(0, 8)}-${sizeLabel}.${requestedExt}`,
    )
    if (!existsSync(cache)) {
      let job = inflight.get(cache)
      if (!job) {
        const format =
          requestedExt === 'jpg' ? 'jpeg' : (requestedExt as 'jpeg' | 'png' | 'webp' | 'avif')
        job = (async () => {
          await acquireTransformSlot(config.concurrency)
          try {
            const out = await config.transformer.transform(
              new Uint8Array(await readFile(original.full)),
              { width, height, format },
            )
            mkdirSync(dirname(cache), { recursive: true })
            const { writeFile } = await import('node:fs/promises')
            await writeFile(cache, out)
          } finally {
            releaseTransformSlot()
          }
        })().finally(() => inflight.delete(cache))
        inflight.set(cache, job)
      }
      // The on-demand contract is "first requester sees a SMALL delay" —
      // enforce it. A pathological encode (large AVIF on a starved host) can
      // take 30s+ or swap-thrash the machine; past the deadline this request
      // degrades to the stored original (a redirect, so the Content-Type
      // stays honest) while the encode keeps running to fill the cache. The
      // browser renders real pixels now; the next visitor gets the variant.
      if (config.encodeTimeoutMs > 0) {
        const finished = await new Promise<boolean>((done) => {
          const timer = setTimeout(() => done(false), config.encodeTimeoutMs)
          const settle = () => {
            clearTimeout(timer)
            done(true) // rejection included — the `await job` below rethrows it
          }
          job.then(settle, settle)
        })
        if (!finished) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: imageLocation(config, `${rel.slice(0, dot)}.${original.ext}`),
              'Cache-Control': 'no-store',
            },
          })
        }
      }
      await job
    }
    file = cache
  }

  try {
    return new Response(new Uint8Array(await readFile(file)), { headers })
  } catch {
    return new Response('not found', { status: 404 })
  }
}
