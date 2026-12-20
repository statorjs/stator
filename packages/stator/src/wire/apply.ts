/**
 * Client-side appliers for the wire protocol — the one implementation of
 * "given patches/directives, mutate the DOM". Used by both the page runtime
 * (client/runtime.ts) and island dispatch (client/dispatch.ts), so the two
 * paths can't drift.
 *
 * Observability: every applied patch/directive dispatches a `stator:*`
 * CustomEvent on `window` (the inspector's contract), regardless of which
 * path applied it. A patch that throws while applying fires
 * `stator:patch-error` instead, and the rest of the batch still applies. A
 * keyed-list op that names a row the page does not show at that index fires
 * `stator:patch-diverged`, and the page reloads without the rest of the batch.
 */
import { setAttr } from './attr-value.ts'
import type { Directive, Patch } from './index.ts'
import {
  elementAt,
  findRegion,
  insertAt,
  moveWithin,
  removeAt,
  replaceRegion,
  rowKey,
} from './region-apply.ts'
import { isSafeNavigationUrl } from './safe-url.ts'

function emit(name: string, detail: unknown): void {
  window.dispatchEvent(new CustomEvent(name, { detail }))
}

export function resolveTarget(target: { kind: 'slot' | 'element'; id: string }): Element | null {
  if (target.kind === 'slot') {
    return document.querySelector(`[data-slot="${target.id}"]`)
  }
  return document.querySelector(`[data-stator-id="${target.id}"]`)
}

function warnMissing(target: { kind: string; id: string }): void {
  // A missing target means this DOM diverged from server truth (stale non-live
  // page, or client code removed server-owned nodes). Inside a `when`/`match`
  // arm or a list row, ids are scoped to the arm or key, so a skipped patch
  // cannot land on other content. Root-scope ids are positional; the layout
  // fingerprint (`stator-layout`) is what keeps a page whose root layout
  // differs from the server's render from being patched at all.
  console.warn(`stator: patch target ${target.kind} "${target.id}" not in DOM — skipped`)
}

type Region = { start: Comment; end: Comment }

/**
 * Whether a keyed-list op finds a different row at its index than the one the
 * server named. The server computes indices from its own rows, so a page that
 * missed a change (it is not live, and another tab or visitor changed the
 * list) or whose rows client code rearranged would otherwise have the op land
 * on a neighbour.
 */
function rowDiverged(
  patch: Extract<Patch, { op: 'insert' | 'remove' | 'move' }>,
  region: Region,
): boolean {
  if (patch.op === 'insert') {
    const next = elementAt(region.start, region.end, patch.index)
    return patch.before === null ? next !== null : rowKey(next) !== patch.before
  }
  const index = patch.op === 'remove' ? patch.index : patch.from
  return rowKey(elementAt(region.start, region.end, index)) !== patch.key
}

/**
 * Apply a batch of patches. `diverged` is called, in place of the rest of the
 * batch, when a keyed-list op shows the page's rows are not the server's. The
 * event that produced the batch has already committed, so a fresh page is the
 * way to show its result.
 */
export function applyPatches(
  patches: Patch[],
  diverged: () => void = () => location.reload(),
): void {
  // Resolve each region's marker pair once per batch. The markers are stable
  // anchors — ops mutate only the nodes between them — so a pair found for one
  // op stays valid for the rest of the batch (keyed lists emit a run of ops on
  // the same slot). null caches a genuine miss.
  const regions = new Map<string, Region | null>()
  const regionFor = (id: string): Region | null => {
    let r = regions.get(id)
    if (r === undefined) {
      r = findRegion(document, id)
      regions.set(id, r)
    }
    return r
  }

  // Each patch applies in its own `try`: one that throws (markup the server's
  // value cannot parse into, a node client code moved) must not take the rest
  // of the batch, or the caller's directives, with it. A keyed-list op after a
  // failed one finds the wrong row at its index, which the key check turns
  // into a reload.
  for (const patch of patches) {
    if (patch.op === 'insert' || patch.op === 'remove' || patch.op === 'move') {
      const region = regionFor(patch.target.id)
      if (region && rowDiverged(patch, region)) {
        console.warn('stator: keyed-list rows differ from the server, reloading', patch)
        emit('stator:patch-diverged', { patch, timestamp: Date.now() })
        diverged()
        return
      }
    }
    let element: Element | null
    try {
      element = applyPatch(patch, regionFor)
    } catch (error) {
      console.error('stator: patch failed to apply', patch, error)
      emit('stator:patch-error', { patch, error, timestamp: Date.now() })
      continue
    }
    emit('stator:patch-applied', { patch, element, timestamp: Date.now() })
  }
}

/** Apply one patch. Returns the element the inspector should flash (or null when
 *  the target is missing or the change left no single node to highlight). */
function applyPatch(patch: Patch, regionFor: (id: string) => Region | null): Element | null {
  // `text`/`attr` address a single node: a text-binding `data-slot` span or a
  // `data-stator-id` element.
  if (patch.op === 'text' || patch.op === 'attr') {
    const element = resolveTarget(patch.target)
    if (!element) {
      warnMissing(patch.target)
      return null
    }
    if (patch.op === 'text') element.textContent = patch.value
    else setAttr(element, patch.name, patch.value)
    return element
  }

  // `html`/`insert`/`remove`/`move` address a REGION delimited by comment
  // markers (`<!--s:id-->…<!--/s:id-->`). Keyed-list ops address element
  // children by index, sequentially: each op sees the DOM as left by the
  // previous one (see wire/index.ts).
  const region = regionFor(patch.target.id)
  if (!region) {
    warnMissing(patch.target)
    return null
  }
  const { start, end } = region
  if (patch.op === 'html') {
    replaceRegion(start, end, patch.value)
    return start.parentElement
  }
  if (patch.op === 'insert') {
    insertAt(start, end, patch.index, patch.value)
    return elementAt(start, end, patch.index)
  }
  if (patch.op === 'remove') {
    removeAt(start, end, patch.index)
    return start.parentElement
  }
  moveWithin(start, end, patch.from, patch.to)
  return elementAt(start, end, patch.to)
}

/** `guarded` takes a reload that carries a `reason`, with the server's token;
 *  without it every reload is immediate. */
export function applyDirectives(
  directives: Directive[],
  guarded?: (reason: 'build' | 'layout', token: string) => void,
): void {
  for (const directive of directives) {
    emit('stator:directive-applied', { directive, timestamp: Date.now() })
    switch (directive.type) {
      case 'navigate':
        // Reject javascript:/vbscript:/data: targets — a navigation directive
        // must not be an in-page script sink or off-document jump.
        if (!isSafeNavigationUrl(directive.to)) {
          console.error('stator: refusing unsafe navigate target', directive.to)
          return
        }
        location.href = directive.to
        return // stop processing further directives; we're leaving
      case 'reload':
        if (directive.reason && guarded) {
          guarded(directive.reason, directive.build ?? directive.layout ?? '')
        } else {
          location.reload()
        }
        return
      case 'push-url':
        if (!isSafeNavigationUrl(directive.to)) {
          console.error('stator: refusing unsafe push-url target', directive.to)
          break
        }
        history.pushState({}, '', directive.to)
        break
      case 'replace-url':
        if (!isSafeNavigationUrl(directive.to)) {
          console.error('stator: refusing unsafe replace-url target', directive.to)
          break
        }
        history.replaceState({}, '', directive.to)
        break
      case 'focus': {
        const el = resolveTarget(directive.target)
        if (el && 'focus' in el && typeof (el as HTMLElement).focus === 'function') {
          ;(el as HTMLElement).focus()
        }
        break
      }
      case 'scroll': {
        const el = resolveTarget(directive.target)
        if (el && 'scrollIntoView' in el) {
          ;(el as HTMLElement).scrollIntoView({
            behavior: directive.behavior ?? 'auto',
          })
        }
        break
      }
      case 'event':
        emit(directive.name, directive.detail)
        break
      default:
        console.error('stator: unknown directive type', directive)
    }
  }
}
