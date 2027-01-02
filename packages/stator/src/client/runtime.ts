/**
 * stator client runtime.
 *
 * Responsibilities:
 *   1. Attach delegated event listeners on document.body for a fixed set of
 *      DOM event types. On fire, look for the nearest ancestor carrying
 *      `data-event-<type>="..."` and POST the JSON descriptor to /__events.
 *   2. Intercept form submissions: when the form has a `data-event-submit`
 *      descriptor, follow the descriptor path, reading the form's controls
 *      into the event when the descriptor came from `machine.submit(...)`;
 *      otherwise POST the form's FormData to its `action` URL.
 *   3. Apply patches in the response according to the wire protocol — see
 *      WIRE.md. Two target kinds (slot, element) × three ops (text, html,
 *      attr) currently implemented.
 *   4. Apply directives (navigate, reload, etc.) after patches.
 *   5. Dispatch `stator:*` CustomEvents on `window` at protocol edges so
 *      inspectors and devtools can observe the traffic without monkey-
 *      patching. See "Observability hooks" below for the contract. The two
 *      outcome events (`stator:dispatch-refused`, `stator:dispatch-error`)
 *      fire from the sending element and bubble to `window`.
 */

import type { Refusal } from '../engine/index.ts'
import { applyDirectives, applyPatches } from '../wire/apply.ts'
import type { Directive, WireEnvelope } from '../wire/index.ts'
import { inOrder, orderState } from '../wire/order.ts'
import { TEMPLATE_EVENTS } from '../wire/template-events.ts'
import { clearReloadGuard, guardedReload, settleReloadGuard } from './build-reload.ts'
import { clientId, newEventId } from './client-id.ts'
import { clearErrors, showRefusal } from './form-errors.ts'
import { readFields } from './form-fields.ts'
import {
  answerOf,
  emitDispatchError,
  emitDispatchRefused,
  errorMessageOf,
  fetchWithTimeout,
  pageLayout,
  pagePattern,
  postEvent,
  refusalIn,
  TimeoutError,
} from './transport.ts'

/* ------------------------------------------------------------------ */
/* In-flight affordance                                                */
/* ------------------------------------------------------------------ */

/** `data-stator-pending` marks the element whose event POST is in flight
 *  (CSS hook: `[data-stator-pending]`). Counted per element so rapid repeat
 *  dispatches keep the attribute until the LAST one settles. */
const pendingCounts = new WeakMap<Element, number>()

function beginPending(el: Element): void {
  pendingCounts.set(el, (pendingCounts.get(el) ?? 0) + 1)
  el.setAttribute('data-stator-pending', '')
}

function endPending(el: Element): void {
  const count = (pendingCounts.get(el) ?? 1) - 1
  if (count <= 0) {
    pendingCounts.delete(el)
    el.removeAttribute('data-stator-pending')
  } else {
    pendingCounts.set(el, count)
  }
}

/* ------------------------------------------------------------------ */
/* Observability hooks                                                 */
/* ------------------------------------------------------------------ */

function emit(name: string, detail: unknown): void {
  window.dispatchEvent(new CustomEvent(name, { detail }))
}

/* ------------------------------------------------------------------ */
/* Event delegation + dispatch                                         */
/* ------------------------------------------------------------------ */

function init(): void {
  for (const type of TEMPLATE_EVENTS) {
    document.body.addEventListener(type, handleEvent)
  }
  settleReloadGuard({
    build: document.querySelector('meta[name="stator-build"]')?.getAttribute('content'),
    layout: pageLayout(),
  })
  initLiveChannel()
}

/** The page's one live channel. `initLiveChannel` is NOT idempotent on its
 *  own — each call mints an EventSource and a watchdog interval — so the
 *  handle is parked here and a second call tears the first one down. Without
 *  this a re-entered `init()` stacked channels that nothing could reach,
 *  each holding a socket against the browser's per-origin cap. */
let liveChannel: { close(): void } | undefined

// Connection-state signal: `data-stator-connection` on the root element
// (CSS hook for offline banners etc.) plus a `stator:connection-state`
// event. Change-guarded — EventSource fires `error` on every failed
// auto-reconnect attempt, and only transitions are worth announcing.
//
// `idle` is a DELIBERATE release, not a fault, and is deliberately its own
// state: apps hang offline banners off `disconnected`/`stale`, and reusing
// either would flash "you're offline" every time a tab loses focus.
let connectionState: string | undefined
function setConnectionState(state: 'connected' | 'disconnected' | 'stale' | 'idle'): void {
  if (state === connectionState) return
  connectionState = state
  document.documentElement.setAttribute('data-stator-connection', state)
  emit('stator:connection-state', { state, timestamp: Date.now() })
}

/** Wait out a guarded reload: no live connection is held or retried, the page
 *  reads as `stale`, and one timer reloads it. */
let holdTimer: ReturnType<typeof setTimeout> | undefined
function hold(delayMs: number): void {
  if (holdTimer !== undefined) return
  liveChannel?.close()
  liveChannel = undefined
  setConnectionState('stale')
  holdTimer = setTimeout(() => {
    holdTimer = undefined
    location.reload()
  }, delayMs)
}

function runDirectives(directives: Directive[]): void {
  applyDirectives(directives, (reason, token) => guardedReload(reason, token, hold))
}

function initLiveChannel(): { close(): void } | undefined {
  liveChannel?.close()
  liveChannel = undefined
  // The next state is announced whatever the last channel ended on.
  connectionState = undefined

  const meta = document.querySelector('meta[name="stator-live"][content="true"]')
  if (!meta) return

  const routeKey = `GET ${location.pathname}${location.search}`
  // Echo the build this page was rendered against (if any) so the server can
  // reload us when it's serving a newer build (dev restart / deploy). Baked
  // into the URL at load time, so it rides EventSource's native reconnect too.
  const build = document.querySelector('meta[name="stator-build"]')?.getAttribute('content')
  const buildParam = build ? `&build=${encodeURIComponent(build)}` : ''
  const layout = pageLayout()
  const layoutParam = layout ? `&layout=${encodeURIComponent(layout)}` : ''
  const pattern = pagePattern()
  const patternParam = pattern ? `&pattern=${encodeURIComponent(pattern)}` : ''
  const url = `/__sse?route=${encodeURIComponent(routeKey)}&client=${encodeURIComponent(clientId)}${buildParam}${layoutParam}${patternParam}`

  let sse: EventSource | null = null
  let lastSeen = Date.now()
  let healthy = false

  const onMessage = (e: MessageEvent): void => {
    lastSeen = Date.now()
    let data: WireEnvelope
    try {
      data = JSON.parse(e.data)
    } catch (err) {
      console.error('stator: malformed SSE message', err)
      return
    }
    // Raw envelope, before interpretation — the observability seam for
    // inspectors and for the dev client, which reads its rebuild/error
    // signals off this instead of opening a second event-stream.
    emit('stator:live-message', { envelope: data, timestamp: Date.now() })
    if (!healthy && !data.directives?.some((d) => d.type === 'reload')) {
      healthy = true
      clearReloadGuard()
    }
    // A message with a place in the connection's order waits for the ones
    // before it. The one that can be missing is this page's own dispatch
    // answer, which travels on another socket.
    void inOrder(data, true, () => {
      if (data.patches) {
        // SSE is server-pushed — no client round-trip to time — so report the
        // apply duration (still the useful "how expensive was this update?").
        const startedAt = performance.now()
        applyPatches(data.patches)
        emit('stator:patches-received', {
          patches: data.patches,
          source: 'sse',
          durationMs: Math.round(performance.now() - startedAt),
          timestamp: Date.now(),
        })
      }
      if (data.directives && data.directives.length > 0) {
        runDirectives(data.directives)
      }
    })
  }

  // Reconnect = resync, never reload. Every fresh /__sse connection gets the
  // server's initial sync (every binding's current value, keyed lists reset
  // wholesale), so a rebuilt channel converges the DOM in place — and the
  // browser's own auto-reconnect on the same instance re-runs that server
  // path too, its sync arriving as an ordinary message. Directives fired
  // during an outage (e.g. a navigate) are not replayed; resync converges
  // state only.
  const connect = (): void => {
    sse?.close()
    const es = new EventSource(url, { withCredentials: true })
    sse = es
    lastSeen = Date.now() // fresh grace period — no instant re-stale loop
    es.addEventListener('open', () => setConnectionState('connected'))
    es.addEventListener('message', onMessage)
    es.addEventListener('error', () => {
      setConnectionState('disconnected')
      if (es.readyState === EventSource.CLOSED) {
        console.warn('stator: SSE permanently closed')
      }
    })
  }

  // A message that never gets its turn means the page missed one. A rebuilt
  // connection resyncs it. A released channel stays released: its page
  // resyncs when it comes back.
  orderState().resync = () => {
    if (sse) connect()
  }

  /** Hand the socket back. `es.close()` also stops EventSource's own
   *  auto-reconnect, so a released channel stays released until we say
   *  otherwise. `asleep` is for a tab that is hidden and still open: the
   *  server is told so first, and calls the session asleep on this page,
   *  where a bare close reads as gone. A page that is being left says
   *  nothing. */
  const release = (asleep: boolean): void => {
    if (!sse) return
    if (asleep) {
      try {
        navigator.sendBeacon?.(
          `/__away?route=${encodeURIComponent(routeKey)}&client=${encodeURIComponent(clientId)}`,
        )
      } catch {
        // Without it the server says the page went offline, which is the default.
      }
    }
    sse.close()
    sse = null
    setConnectionState('idle')
  }

  // Zombie watchdog. A half-open connection (device sleep, silent NAT drop)
  // never fires `error` — EventSource just sits "open" and silent forever,
  // and the page quietly stops being live. The server sends an observable
  // ping every 25s; two missed pings while the page is VISIBLE means the
  // channel is dead, and a rebuilt connection re-syncs. Hidden tabs are
  // either still in their grace period or already released — neither wants a
  // staleness reconnect.
  const STALE_MS = 65_000
  const checkStale = (): void => {
    if (document.hidden || !sse) return
    if (Date.now() - lastSeen > STALE_MS) {
      console.warn('stator: SSE channel stale — reconnecting to re-sync')
      setConnectionState('stale')
      connect()
    }
  }

  // ── Proactive release ────────────────────────────────────────────────────
  // A live page holds one HTTP/1.1 socket for as long as it is open, and the
  // browser's per-origin pool (6 in Chrome) is shared across every tab in the
  // profile — so background tabs spend the foreground tab's budget, and
  // enough of them wedge every request to the origin. Browsers never reclaim
  // these on their own: hiding a tab throttles timers but leaves sockets
  // untouched.
  //
  // Releasing is cheap here because reconnect is a full resync: a fresh
  // /__sse gets the server's initial sync, so a released page converges in
  // place on return. Nothing durable rides the connection — session state
  // lives in the Store, `after` timers in a process-wide registry, in-flight
  // effects in a process-wide map — so dropping one costs a re-render, not a
  // fact.
  const HIDDEN_GRACE_MS = 30_000
  let releaseTimer: ReturnType<typeof setTimeout> | undefined

  const cancelRelease = (): void => {
    if (releaseTimer === undefined) return
    clearTimeout(releaseTimer)
    releaseTimer = undefined
  }

  const onVisibility = (): void => {
    if (document.hidden) {
      // Grace period, not an immediate drop: alt-tabbing away for a moment is
      // not abandonment, and every reconnect costs a full route render server
      // side. Hidden-tab timer throttling is 1/s, so this fires ~on time; the
      // 1/min intensive throttling only starts at 5 minutes, long after.
      cancelRelease()
      releaseTimer = setTimeout(() => release(true), HIDDEN_GRACE_MS)
    } else {
      cancelRelease()
      if (!sse) connect()
      else checkStale()
    }
  }

  // A frozen tab runs no timers at all, so the grace period would never
  // elapse — release synchronously on the way in. `resume` fires when the
  // browser thaws the page without a navigation.
  const onFreeze = (): void => {
    cancelRelease()
    release(true)
  }
  const onResume = (): void => {
    if (!document.hidden && !sse) connect()
  }

  // pagehide covers both exits: `persisted` means bfcache (the document
  // survives, and would otherwise sit in the cache still holding a socket and
  // pinning a SessionRuntime), plain unload means it's going away. Either way
  // the connection has no further use. pageshow with `persisted` is the
  // bfcache restore — reconnect and resync.
  const onPageHide = (): void => {
    cancelRelease()
    // The page is being left, or put in the back-forward cache. Either way
    // nobody has it in front of them, and it is not a tab waiting to be seen.
    release(false)
  }
  const onPageShow = (e: PageTransitionEvent): void => {
    if (e.persisted && !document.hidden && !sse) connect()
  }

  const watchdog = setInterval(checkStale, 10_000)
  document.addEventListener('visibilitychange', onVisibility)
  document.addEventListener('freeze', onFreeze)
  document.addEventListener('resume', onResume)
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('pageshow', onPageShow)

  connect()

  liveChannel = {
    close(): void {
      clearInterval(watchdog)
      cancelRelease()
      document.removeEventListener('visibilitychange', onVisibility)
      document.removeEventListener('freeze', onFreeze)
      document.removeEventListener('resume', onResume)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
      sse?.close()
      sse = null
    },
  }
  return liveChannel
}

function handleEvent(e: Event): void {
  const target = e.target as Element | null
  if (!target) return

  // Form submissions: prefer data-event-submit descriptor if present,
  // otherwise intercept based on form's action attribute.
  if (e.type === 'submit') {
    const form = target.closest('form') as HTMLFormElement | null
    if (form) {
      const descriptorAttr = form.getAttribute('data-event-submit')
      if (descriptorAttr) {
        e.preventDefault()
        let descriptor: Descriptor
        try {
          descriptor = JSON.parse(descriptorAttr)
        } catch {
          console.error('stator: malformed event descriptor on form', form, descriptorAttr)
          return
        }
        if (descriptor.form) void submitFields(descriptor, form, submitterOf(e))
        else void dispatchEvent(descriptor, form)
        return
      }
      // Opt-in interception via `data-stator-enhance`. Plain forms without
      // the attribute submit normally — they may legitimately point at
      // third-party endpoints, or want browser-default behavior for SEO,
      // accessibility, or focus management. Auto-intercepting every form
      // would silently change HTML semantics in ways the developer never
      // asked for.
      if (
        form.hasAttribute('data-stator-enhance') &&
        form.action &&
        form.method.toLowerCase() === 'post'
      ) {
        e.preventDefault()
        void submitForm(form, submitterOf(e))
        return
      }
      // Fall through: nothing to intercept, browser default submit.
      return
    }
  }

  const attrName = `data-event-${e.type}`
  const el = target.closest(`[${attrName}]`)
  if (!el) return
  const raw = el.getAttribute(attrName)
  if (!raw) return

  let descriptor: Descriptor
  try {
    descriptor = JSON.parse(raw)
  } catch {
    console.error('stator: malformed event descriptor on', el, raw)
    return
  }

  void dispatchEvent(descriptor, el)
}

/** The button a submit came from, as the browser reports it. */
function submitterOf(e: Event): HTMLElement | null {
  return (e as SubmitEvent).submitter ?? null
}

interface Descriptor {
  machine: string
  event: { type: string; [k: string]: unknown }
  /** Set by `machine.submit(...)`: the form's controls are the event's fields. */
  form?: true
  /** `false` when the form asked to be left as typed after a commit. */
  reset?: false
}

/**
 * Send a form's controls as the fields of its event. The fields the page
 * fixed at render win over a control of the same name. A submit while one is
 * in flight is ignored.
 *
 * A committed event shows in the patches its machine's new state produced,
 * and the form is then reset, so that what was sent is not sitting in it to
 * be sent again. A form whose event started an effect is not reset: the
 * effect may yet refuse what was typed. A refused event shows in the form's error elements, and the
 * form is left as the visitor typed it, to be corrected.
 */
async function submitFields(
  descriptor: Descriptor,
  form: HTMLFormElement,
  submitter: HTMLElement | null,
): Promise<void> {
  if (pendingCounts.has(form)) return
  clearErrors(form)
  const event = { ...readFields(form, submitter), ...descriptor.event }
  const answer = await dispatchEvent({ machine: descriptor.machine, event }, form)
  if (!answer) return
  if (!answer.committed) showRefusal(form, answer.refusal)
  // An event whose effect is still working may yet be refused by what the
  // effect finds out, so what was typed stays until the page moves on.
  else if (descriptor.reset !== false && !answer.started) resetForm(form)
}

/**
 * Put a form back to what it was rendered with, once what was typed in it
 * has been taken. It is the browser's own reset: a control returns to its
 * `value` attribute, which a patch has by now set to the saved value where
 * the page renders one. A form the answer replaced or removed is left alone.
 */
function resetForm(form: HTMLFormElement): void {
  if (form.isConnected) form.reset()
}

/** Resolves with the machine's answer, or `undefined` when none arrived. */
async function dispatchEvent(
  descriptor: { machine: string; event: { type: string } },
  el?: Element,
): Promise<{ committed: boolean; refusal?: Refusal; started?: boolean } | undefined> {
  const routeKey = `GET ${location.pathname}${location.search}`

  if (el) beginPending(el)
  try {
    // `postEvent` fires `stator:event-sent` and `stator:patches-received`.
    // The outcome events fire from `el` and bubble (see transport.ts).
    const result = await postEvent({ ...descriptor, eventId: newEventId() }, routeKey, el)
    if (!result.ok) return undefined
    // A 200, or a 422 that carries a refusal: both are envelopes. On a live
    // page the answer is applied at its place among the stream's messages.
    await inOrder(result.envelope, false, () => applyEnvelope(result.envelope))
    // An answer that did not commit is reported, not dropped: a template send
    // has no caller, so the window event is how the page learns of it.
    const answer = answerOf(result)
    if (!answer.committed) emitDispatchRefused(descriptor, answer.refusal, el)
    return answer
  } finally {
    if (el) endPending(el)
  }
}

/**
 * Submit a plain HTML form to its action URL with FormData. Signals
 * `Accept: application/json` so the server returns the directives envelope
 * even though the form looks like a normal browser submission.
 *
 * A route that refuses the body (its `body` schema, or a handler that answers
 * with a refusal) is shown in the form's error elements, as a refused machine
 * event is, and the form is left as the visitor typed it. A route that takes
 * the form resets it, unless the form says `data-stator-reset="false"`.
 */
async function submitForm(form: HTMLFormElement, submitter: HTMLElement | null): Promise<void> {
  if (pendingCounts.has(form)) return
  clearErrors(form)
  const formData = new FormData(form)
  // The button that was pressed is part of what a form sends.
  const pressed = submitter as HTMLButtonElement | null
  if (pressed?.name && !pressed.disabled) formData.append(pressed.name, pressed.value)
  const startedAt = performance.now()
  beginPending(form)
  let refused: { refusal: Refusal } | undefined
  try {
    let res: Response
    try {
      res = await fetchWithTimeout(form.action, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        body: formData,
      })
    } catch (err) {
      console.error('stator: network error during form submit', err)
      emitDispatchError({ phase: err instanceof TimeoutError ? 'timeout' : 'network' }, {}, form)
      return
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      const message = errorMessageOf(text)
      const refusal = refusalIn(text)
      // A refusal is an answer about what was typed, not a fault to log.
      if (!refusal) console.error('stator: form submit failed', res.status, text)
      emitDispatchError(
        { phase: 'http', status: res.status, ...(message !== undefined ? { message } : {}) },
        {},
        form,
      )
      if (refusal) refused = { refusal }
      return
    }
    await applyEnvelopeFromResponse(res, startedAt, 'post')
    if (form.getAttribute('data-stator-reset') !== 'false') resetForm(form)
  } finally {
    endPending(form)
    if (refused) showRefusal(form, refused.refusal)
  }
}

/** Resolves with the envelope it applied, or `undefined` when the body was
 *  not one. */
async function applyEnvelopeFromResponse(
  res: Response,
  startedAt: number,
  source: 'post' | 'sse',
): Promise<WireEnvelope | undefined> {
  let data: WireEnvelope
  try {
    data = await res.json()
  } catch (err) {
    console.error('stator: malformed response', err)
    return undefined
  }
  if (data.patches) {
    emit('stator:patches-received', {
      patches: data.patches,
      source,
      durationMs: Math.round(performance.now() - startedAt),
      timestamp: Date.now(),
    })
  }
  applyEnvelope(data)
  return data
}

function applyEnvelope(data: WireEnvelope): void {
  if (data.patches) applyPatches(data.patches)
  if (data.directives && data.directives.length > 0) {
    runDirectives(data.directives)
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init)
} else {
  init()
}

// Exported for tests only — the runtime self-initializes above, and the
// client bundle (esbuild IIFE) ignores exports. Re-calling init() is safe:
// addEventListener dedupes an identical listener reference, and the live
// channel closes its predecessor before opening a replacement.
export { init, initLiveChannel }
