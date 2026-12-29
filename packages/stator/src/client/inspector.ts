/**
 * Stator dev inspector — a framework-owned, dev-only observability toolbar.
 *
 * Auto-injected by `createDevApp` (never in production). Two tabs in a
 * height-adjustable drawer (drag the top edge; the size persists):
 *
 * - **Wire** subscribes to the public `stator:*` CustomEvent contract the
 *   client runtime dispatches on `window` and renders one row per outgoing
 *   event (↑) and per incoming patch batch (↓), a row per failure (✕) and
 *   per refusal (⊘, with the refusal's code), plus a brief flash on each
 *   patched element.
 * - **Machines** fetches `/@stator/inspect` — the dev server's cookie-scoped
 *   state endpoint — into a master-detail view: a nav listing every machine
 *   with its live state (your session's machines first, then shared-lifecycle
 *   machines, which are process-global and labeled as such — their context is
 *   whatever the app aggregates there), and a detail pane with the selected
 *   machine's context and accepted events. The endpoint exists only on the
 *   dev server, so on a production page that opted into the toolbar the tab
 *   degrades to a notice.
 *
 * The wire tab depends on nothing but the public event contract — the same
 * surface any external devtool would use. Self-contained: it injects its own
 * styles.
 *
 * The widget is a `<stator-inspector>` custom element with a shadow root
 * (the Astro-dev-toolbar / vite-error-overlay pattern): the inspected app's
 * global element selectors can't restyle the toolbar, and the toolbar's styles
 * provably can't touch the page. Only the element-flash styles live at
 * document level (they decorate app nodes), in the lowest-priority
 * `@layer stator-inspector` so the app always wins over them.
 */

import inspectorCss from './inspector.css'
import flashCss from './inspector-flash.css'

const STORAGE_KEY = 'stator:inspector:open'
const TAB_KEY = 'stator:inspector:tab'
const HEIGHT_KEY = 'stator:inspector:height'
const SELECTED_KEY = 'stator:inspector:machine'
const ROUTES_SELECTION = '@routes' // storage sentinel; machine names are identifiers
const MAX_ENTRIES = 40
const FLASH_MS = 1200
const REFRESH_DEBOUNCE_MS = 250
const MIN_DRAWER_PX = 140

const w = window as unknown as { __statorInspectorMounted?: boolean }

/** Structural mirror of the server's InspectPayload — the toolbar depends on
 *  the wire shape, not the server module. */
interface TransitionDesc {
  to?: string
  guarded: boolean
  action: boolean
  emits: string[]
  effect: boolean
}
interface StateDesc {
  on: Record<string, TransitionDesc[]>
  entry: boolean
  after: Array<{ delay: number | 'dynamic'; send: string }>
}
interface MachineDesc {
  name: string
  lifecycle: 'shared' | 'session'
  persist: boolean
  initial: string
  states: Record<string, StateDesc>
  on: Record<string, TransitionDesc[]>
  events: string[]
  serverOnly: string[]
  selectors: string[]
  /** The machines declared in `peers:`. */
  peers: string[]
  context: unknown
  hash?: string
}
interface SnapshotDesc {
  value: string[]
  context: unknown
  code?: string
}
interface InspectPayloadDesc {
  machines: MachineDesc[]
  session: Record<string, SnapshotDesc | null>
  app: Record<string, SnapshotDesc>
  routes: Array<{
    urlPath: string
    methods: Record<string, { kind: string; reads: string[]; live?: boolean }>
  }>
}

function escapeHtml(s: unknown): string {
  if (s == null) return ''
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function fmtTime(t: number): string {
  const d = new Date(t)
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`
}

function summarizePatches(patches: Array<{ op: string }>): string {
  const counts: Record<string, number> = {}
  for (const p of patches) counts[p.op] = (counts[p.op] || 0) + 1
  return Object.keys(counts)
    .sort()
    .map((op) => `${op}·${counts[op]}`)
    .join('  ')
}

function formatEventParams(event: Record<string, unknown>): string {
  const { type: _type, ...rest } = event
  const keys = Object.keys(rest)
  if (keys.length === 0) return ''
  return keys.map((k) => `${k}=${JSON.stringify(rest[k])}`).join(' ')
}

const snapshotOf = (p: InspectPayloadDesc, m: MachineDesc): SnapshotDesc | null | undefined =>
  m.lifecycle === 'session' ? p.session[m.name] : p.app[m.name]

const leafOf = (m: MachineDesc, snap: SnapshotDesc | null | undefined): string =>
  snap ? (snap.value[snap.value.length - 1] ?? m.initial) : m.initial

/** Stale = a PERSISTED snapshot stamped by different machine code (absent
 *  stamp included — a pre-policy snapshot also resets on hydration). Session
 *  machines only: a shared machine's snapshot is the live actor's, which never
 *  carries the persist-time `code` stamp and can't be stale — it is, by
 *  construction, running the current code. */
const isStale = (m: MachineDesc, snap: SnapshotDesc | null | undefined): boolean =>
  m.lifecycle === 'session' && Boolean(snap && m.hash && snap.code !== m.hash)

/** Events the machine accepts in `leaf`: the state's own handlers plus the
 *  machine-level fallbacks the state doesn't shadow — actor.send's lookup. */
function acceptedEvents(
  m: MachineDesc,
  leaf: string,
): Array<{ type: string; serverOnly: boolean; guarded: boolean }> {
  const stateOn = m.states[leaf]?.on ?? {}
  const merged: Record<string, TransitionDesc[]> = { ...m.on, ...stateOn }
  return Object.keys(merged)
    .sort()
    .map((type) => ({
      type,
      serverOnly: m.serverOnly.includes(type),
      guarded: (merged[type] ?? []).every((t) => t.guarded),
    }))
}

const STALE_TITLE =
  'the persisted snapshot was written by different machine code — this session resets on its next request'

function navRow(m: MachineDesc, p: InspectPayloadDesc, active: boolean): string {
  const snap = snapshotOf(p, m)
  const leaf = leafOf(m, snap)
  return `<button type="button" class="stator-inspector-mnav-row${active ? ' stator-inspector-mnav-row--active' : ''}" data-name="${escapeHtml(m.name)}">
    <span class="stator-inspector-mnav-name">${escapeHtml(m.name)}</span>
    <span class="stator-inspector-mnav-state">${escapeHtml(leaf)}${isStale(m, snap) ? `<span class="stator-inspector-stale" title="${STALE_TITLE}">!</span>` : ''}</span>
  </button>`
}

/** A cross-link chip selecting a machine's detail — wired up after render. */
const machineChip = (name: string): string =>
  `<button type="button" class="stator-inspector-chip stator-inspector-chip--link" data-machine="${escapeHtml(name)}">${escapeHtml(name)}</button>`

const isNavigable = (r: InspectPayloadDesc['routes'][number]): boolean =>
  r.methods.GET !== undefined && !/[:*]/.test(r.urlPath)

function machineDetail(
  m: MachineDesc,
  snap: SnapshotDesc | null | undefined,
  payload: InspectPayloadDesc,
): string {
  const leaf = leafOf(m, snap)
  const context = snap ? snap.context : m.context
  const chips = acceptedEvents(m, leaf)
    .map(
      (e) =>
        `<span class="stator-inspector-chip${e.serverOnly ? ' stator-inspector-chip--server' : ''}" title="${e.serverOnly ? 'server-only — clients may not dispatch this' : 'dispatchable'}${e.guarded ? '; guarded' : ''}">${escapeHtml(e.type)}${e.guarded ? '<span class="stator-inspector-chip-guard">?</span>' : ''}</span>`,
    )
    .join('')
  // The graph glue: which machines this one consults (its peers), and which
  // routes read it.
  // Navigable routes render as real links (go look at the page showing this
  // machine); parameterized ones stay text.
  const peers = m.peers.map(machineChip).join('')
  const readBy = payload.routes
    .filter((r) => Object.values(r.methods).some((meth) => meth.reads.includes(m.name)))
    .map((r) =>
      isNavigable(r)
        ? `<a class="stator-inspector-chip stator-inspector-chip--link" href="${escapeHtml(r.urlPath)}">${escapeHtml(r.urlPath)}</a>`
        : `<span class="stator-inspector-chip">${escapeHtml(r.urlPath)}</span>`,
    )
    .join('')
  return `<div class="stator-inspector-detail-head">
      <span class="stator-inspector-machine">${escapeHtml(m.name)}</span>
      <span class="stator-inspector-badge">${m.lifecycle}${m.persist ? ' · persist' : ''}</span>
      <span class="stator-inspector-state">${escapeHtml(leaf)}${snap ? '' : ' <span class="stator-inspector-dim">(initial — not touched this session)</span>'}</span>
      ${isStale(m, snap) ? `<span class="stator-inspector-stale" title="${STALE_TITLE}">stale</span>` : ''}
    </div>
    <div class="stator-inspector-accepts">accepts ${chips || '<span class="stator-inspector-dim">nothing in this state</span>'}</div>
    ${peers ? `<div class="stator-inspector-accepts">peers ${peers}</div>` : ''}
    <div class="stator-inspector-accepts">read by ${readBy || '<span class="stator-inspector-dim">no routes</span>'}</div>
    <pre class="stator-inspector-context${snap ? '' : ' stator-inspector-context--initial'}">${escapeHtml(JSON.stringify(context, null, 2))}</pre>`
}

function routesDetail(payload: InspectPayloadDesc): string {
  const rows = payload.routes
    .map((r) => {
      const methods = Object.entries(r.methods)
        .map(([method, m]) => {
          const reads = m.reads.length
            ? m.reads.map(machineChip).join('')
            : '<span class="stator-inspector-dim">no reads</span>'
          return `<span class="stator-inspector-route-method">${escapeHtml(method)}·${escapeHtml(m.kind)}${m.live ? '·live' : ''}</span> ${reads}`
        })
        .join('<br>')
      // A static GET route is navigable — render it as a real link (cmd-click
      // works; the toolbar's persisted state survives the navigation). A
      // parameterized path has no concrete URL to offer.
      const path = isNavigable(r)
        ? `<a class="stator-inspector-route-path" href="${escapeHtml(r.urlPath)}">${escapeHtml(r.urlPath)}</a>`
        : `<span class="stator-inspector-route-path">${escapeHtml(r.urlPath)}</span>`
      return `<div class="stator-inspector-route">${path}<span>${methods}</span></div>`
    })
    .join('')
  return `<div class="stator-inspector-detail-head"><span class="stator-inspector-machine">Routes</span><span class="stator-inspector-badge">url → reads</span></div>${rows || '<p class="stator-inspector-empty">No routes discovered.</p>'}`
}

function mount(): void {
  // Flash styles decorate APP elements, so they can't live in the widget's
  // shadow — they're document-level, in `@layer stator-inspector` (see
  // inspector-flash.css) so the app's own (unlayered) styles always win.
  const flashSheet = new CSSStyleSheet()
  flashSheet.replaceSync(flashCss)
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, flashSheet]

  // The widget itself: a custom element whose shadow root carries the markup
  // and styles — isolated from the page's cascade in both directions.
  if (!customElements.get('stator-inspector')) {
    customElements.define('stator-inspector', class extends HTMLElement {})
  }
  const root = document.createElement('stator-inspector')
  const shadow = root.attachShadow({ mode: 'open' })
  const widgetSheet = new CSSStyleSheet()
  widgetSheet.replaceSync(inspectorCss)
  shadow.adoptedStyleSheets = [widgetSheet]
  shadow.innerHTML = `
    <button class="stator-inspector-toggle" type="button" aria-label="Show stator inspector">
      <span aria-hidden="true">{ }</span> Inspect
    </button>
    <section class="stator-inspector-drawer" aria-label="Stator inspector" hidden>
      <div class="stator-inspector-grip" title="Drag to resize"></div>
      <header class="stator-inspector-header">
        <span class="stator-inspector-title"><span class="stator-inspector-dot" aria-hidden="true"></span> Stator inspector</span>
        <nav class="stator-inspector-tabs" aria-label="Inspector tabs">
          <button class="stator-inspector-tab" type="button" data-tab="wire">Wire</button>
          <button class="stator-inspector-tab" type="button" data-tab="machines">Machines</button>
        </nav>
        <span class="stator-inspector-legend">
          <span class="stator-inspector-key stator-inspector-key--up">↑ event</span>
          <span class="stator-inspector-key stator-inspector-key--down">↓ patches</span>
        </span>
        <button class="stator-inspector-clear" type="button" title="Clear log">clear</button>
        <button class="stator-inspector-refresh" type="button" title="Refresh machine state" hidden>refresh</button>
        <button class="stator-inspector-close" type="button" aria-label="Close inspector">×</button>
      </header>
      <div class="stator-inspector-body">
        <p class="stator-inspector-empty">Interact with the page to see events and patches.</p>
      </div>
      <div class="stator-inspector-machines" hidden>
        <p class="stator-inspector-empty">Loading machine state…</p>
      </div>
    </section>`
  document.body.appendChild(root)

  const q = (sel: string) => shadow.querySelector(sel) as HTMLElement
  const drawer = q('.stator-inspector-drawer')
  const body = q('.stator-inspector-body')
  const machinesEl = q('.stator-inspector-machines')
  const toggle = q('.stator-inspector-toggle')
  const legend = q('.stator-inspector-legend')
  const clearBtn = q('.stator-inspector-clear')
  const refreshBtn = q('.stator-inspector-refresh')
  const grip = q('.stator-inspector-grip')

  // ── Drawer resize: drag the top edge; height persists ────────────────────
  const clampHeight = (h: number): number =>
    Math.min(Math.max(h, MIN_DRAWER_PX), Math.round(window.innerHeight * 0.85))
  const applyHeight = (h: number): void => {
    drawer.style.height = `${clampHeight(h)}px`
    drawer.style.maxHeight = 'none'
  }
  try {
    const stored = Number.parseInt(localStorage.getItem(HEIGHT_KEY) ?? '', 10)
    if (Number.isFinite(stored)) applyHeight(stored)
  } catch {}
  grip.addEventListener('pointerdown', (e: PointerEvent) => {
    e.preventDefault()
    grip.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => applyHeight(window.innerHeight - ev.clientY)
    const up = () => {
      grip.removeEventListener('pointermove', move)
      grip.removeEventListener('pointerup', up)
      try {
        localStorage.setItem(HEIGHT_KEY, String(Number.parseInt(drawer.style.height, 10)))
      } catch {}
    }
    grip.addEventListener('pointermove', move)
    grip.addEventListener('pointerup', up)
  })

  // ── Machines tab: fetch + master-detail render ───────────────────────────
  let refreshTimer: number | undefined
  let lastPayload: InspectPayloadDesc | undefined
  let selected: string = ((): string => {
    try {
      return localStorage.getItem(SELECTED_KEY) ?? ''
    } catch {
      return ''
    }
  })()

  const renderMachines = (payload: InspectPayloadDesc): void => {
    lastPayload = payload
    // Your session's machines first — they're what you came to see.
    const session = payload.machines.filter((m) => m.lifecycle === 'session')
    const appMachines = payload.machines.filter((m) => m.lifecycle === 'shared')
    // A stored selection may name a machine that no longer exists.
    const names = new Set(payload.machines.map((m) => m.name))
    if (selected !== ROUTES_SELECTION && !names.has(selected)) {
      selected = session[0]?.name ?? appMachines[0]?.name ?? ROUTES_SELECTION
    }
    const section = (label: string, machines: MachineDesc[]): string =>
      machines.length
        ? `<div class="stator-inspector-mnav-head">${label}</div>${machines.map((m) => navRow(m, payload, selected === m.name)).join('')}`
        : ''
    const nav = `<nav class="stator-inspector-mnav">
      ${section('your session', session)}
      ${section('app · process-global', appMachines)}
      <div class="stator-inspector-mnav-head">pages</div>
      <button type="button" class="stator-inspector-mnav-row${selected === ROUTES_SELECTION ? ' stator-inspector-mnav-row--active' : ''}" data-routes>
        <span class="stator-inspector-mnav-name">Routes</span>
        <span class="stator-inspector-mnav-state">${payload.routes.length}</span>
      </button>
    </nav>`
    const selectedMachine = payload.machines.find((m) => m.name === selected)
    const detail =
      selected === ROUTES_SELECTION || !selectedMachine
        ? routesDetail(payload)
        : machineDetail(selectedMachine, snapshotOf(payload, selectedMachine), payload)
    // Re-render in place, keeping each pane's scroll position (live refreshes
    // arrive on every patch batch — a jumping pane would be unusable).
    const prevNav = machinesEl.querySelector('.stator-inspector-mnav')
    const prevDetail = machinesEl.querySelector('.stator-inspector-mdetail')
    const navScroll = prevNav?.scrollTop ?? 0
    const detailScroll = prevDetail?.scrollTop ?? 0
    machinesEl.innerHTML = `${nav}<div class="stator-inspector-mdetail">${detail}</div>`
    const navEl = machinesEl.querySelector('.stator-inspector-mnav')
    const detailEl = machinesEl.querySelector('.stator-inspector-mdetail')
    if (navEl) navEl.scrollTop = navScroll
    if (detailEl) detailEl.scrollTop = detailScroll
    const select = (name: string): void => {
      selected = name
      try {
        localStorage.setItem(SELECTED_KEY, selected)
      } catch {}
      if (lastPayload) renderMachines(lastPayload)
    }
    for (const row of Array.from(
      machinesEl.querySelectorAll<HTMLButtonElement>('.stator-inspector-mnav-row'),
    )) {
      row.addEventListener('click', () =>
        select('routes' in row.dataset ? ROUTES_SELECTION : (row.dataset.name ?? '')),
      )
    }
    // Cross-link chips (route reads, a machine's peers) select that machine.
    for (const chip of Array.from(
      machinesEl.querySelectorAll<HTMLButtonElement>('button[data-machine]'),
    )) {
      chip.addEventListener('click', () => select(chip.dataset.machine ?? ''))
    }
  }
  const refreshMachines = (): void => {
    fetch('/@stator/inspect', { headers: { Accept: 'application/json' } })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((payload: InspectPayloadDesc) => renderMachines(payload))
      .catch(() => {
        machinesEl.innerHTML =
          '<p class="stator-inspector-empty">State inspection is served by the dev server only — this page has the wire toolbar without it.</p>'
      })
  }
  const scheduleRefresh = (): void => {
    if (drawer.hidden || machinesEl.hidden) return
    window.clearTimeout(refreshTimer)
    refreshTimer = window.setTimeout(refreshMachines, REFRESH_DEBOUNCE_MS)
  }

  // ── Tabs ─────────────────────────────────────────────────────────────────
  const tabs = Array.from(shadow.querySelectorAll<HTMLButtonElement>('.stator-inspector-tab'))
  const setTab = (tab: string) => {
    try {
      localStorage.setItem(TAB_KEY, tab)
    } catch {}
    const machines = tab === 'machines'
    body.hidden = machines
    machinesEl.hidden = !machines
    legend.hidden = machines
    clearBtn.hidden = machines
    refreshBtn.hidden = !machines
    for (const t of tabs) t.classList.toggle('stator-inspector-tab--active', t.dataset.tab === tab)
    if (machines) refreshMachines()
  }
  for (const t of tabs) t.addEventListener('click', () => setTab(t.dataset.tab ?? 'wire'))

  const setOpen = (open: boolean) => {
    try {
      localStorage.setItem(STORAGE_KEY, open ? 'true' : 'false')
    } catch {}
    ;(drawer as HTMLElement).hidden = !open
    ;(toggle as HTMLElement).hidden = open
    if (open && !machinesEl.hidden) refreshMachines()
  }
  let initiallyOpen = true
  try {
    initiallyOpen = localStorage.getItem(STORAGE_KEY) !== 'false'
  } catch {}
  let initialTab = 'wire'
  try {
    initialTab = localStorage.getItem(TAB_KEY) === 'machines' ? 'machines' : 'wire'
  } catch {}
  setTab(initialTab)
  setOpen(initiallyOpen)

  toggle.addEventListener('click', () => setOpen(true))
  q('.stator-inspector-close').addEventListener('click', () => setOpen(false))
  refreshBtn.addEventListener('click', refreshMachines)
  clearBtn.addEventListener('click', () => {
    body.innerHTML = '<p class="stator-inspector-empty">Log cleared.</p>'
  })

  const addEntry = (kind: 'up' | 'down', html: string, detail: unknown) => {
    const empty = body.querySelector('.stator-inspector-empty')
    if (empty) empty.remove()
    const row = document.createElement('div')
    row.className = `stator-inspector-row stator-inspector-row--${kind}`
    row.innerHTML = html
    const expand = document.createElement('pre')
    expand.className = 'stator-inspector-detail'
    expand.hidden = true
    expand.textContent = JSON.stringify(detail, null, 2)
    row.appendChild(expand)
    ;(row.querySelector('.stator-inspector-summary') as HTMLElement).addEventListener(
      'click',
      () => {
        expand.hidden = !expand.hidden
      },
    )
    body.insertBefore(row, body.firstChild)
    while (body.children.length > MAX_ENTRIES) body.removeChild(body.lastChild as Node)
  }

  window.addEventListener('stator:event-sent', (e: Event) => {
    const { machine, event, timestamp } = (e as CustomEvent).detail
    addEntry(
      'up',
      `<div class="stator-inspector-summary">
        <span class="stator-inspector-time">${fmtTime(timestamp)}</span>
        <span class="stator-inspector-arrow">↑</span>
        <span class="stator-inspector-machine">${escapeHtml(machine)}</span>
        <span class="stator-inspector-event-type">${escapeHtml(event.type)}</span>
        <span class="stator-inspector-params">${escapeHtml(formatEventParams(event))}</span>
      </div>`,
      (e as CustomEvent).detail,
    )
  })

  window.addEventListener('stator:dispatch-error', (e: Event) => {
    const { machine, phase, status, message, timestamp } = (e as CustomEvent).detail
    const params = [status != null ? String(status) : '', message ?? ''].filter(Boolean).join(' ')
    addEntry(
      'up',
      `<div class="stator-inspector-summary">
        <span class="stator-inspector-time">${fmtTime(timestamp)}</span>
        <span class="stator-inspector-arrow">✕</span>
        <span class="stator-inspector-machine">${escapeHtml(machine ?? 'form')}</span>
        <span class="stator-inspector-event-type">${escapeHtml(phase)}</span>
        <span class="stator-inspector-params">${escapeHtml(params)}</span>
      </div>`,
      (e as CustomEvent).detail,
    )
  })

  // A refusal is an answer, not a failure: its own row, with the code the
  // guard gave (none for a bare `committed: false`).
  window.addEventListener('stator:dispatch-refused', (e: Event) => {
    const { machine, event, refusal, timestamp } = (e as CustomEvent).detail
    const reason = refusal
      ? escapeHtml(refusal.code)
      : '<span class="stator-inspector-dim">no reason</span>'
    addEntry(
      'up',
      `<div class="stator-inspector-summary">
        <span class="stator-inspector-time">${fmtTime(timestamp)}</span>
        <span class="stator-inspector-arrow">⊘</span>
        <span class="stator-inspector-machine">${escapeHtml(machine)}</span>
        <span class="stator-inspector-event-type">${escapeHtml(event?.type)} refused</span>
        <span class="stator-inspector-params">${reason}</span>
      </div>`,
      (e as CustomEvent).detail,
    )
  })

  window.addEventListener('stator:patch-error', (e: Event) => {
    const { patch, error, timestamp } = (e as CustomEvent).detail
    const reason = error instanceof Error ? error.message : String(error)
    addEntry(
      'down',
      `<div class="stator-inspector-summary">
        <span class="stator-inspector-time">${fmtTime(timestamp)}</span>
        <span class="stator-inspector-arrow">✕</span>
        <span class="stator-inspector-machine">patch ${escapeHtml(patch.op)}</span>
        <span class="stator-inspector-event-type">${escapeHtml(`${patch.target.kind} ${patch.target.id}`)}</span>
        <span class="stator-inspector-params">${escapeHtml(reason)}</span>
      </div>`,
      // An Error serializes to `{}`; keep its message in the expandable detail.
      { patch, error: reason, timestamp },
    )
  })

  window.addEventListener('stator:patches-received', (e: Event) => {
    const { patches, source, durationMs, timestamp } = (e as CustomEvent).detail
    const timing = durationMs != null ? `${durationMs}ms` : ''
    const sourceLabel = source === 'sse' ? '(sse push)' : '(post)'
    addEntry(
      'down',
      `<div class="stator-inspector-summary">
        <span class="stator-inspector-time">${fmtTime(timestamp)}</span>
        <span class="stator-inspector-arrow">↓</span>
        <span class="stator-inspector-machine">${patches.length} patch${patches.length === 1 ? '' : 'es'}</span>
        <span class="stator-inspector-event-type">${escapeHtml(summarizePatches(patches))}</span>
        <span class="stator-inspector-params">${sourceLabel} ${timing}</span>
      </div>`,
      (e as CustomEvent).detail,
    )
    // Patches mean state moved — keep the Machines tab current while visible.
    scheduleRefresh()
  })

  window.addEventListener('stator:patch-applied', (e: Event) => {
    const { patch, element } = (e as CustomEvent).detail
    if (!element) return
    // Only flash while the drawer is open — the flash is an inspection aid, not
    // ambient page decoration; a closed inspector shouldn't touch the app.
    if (drawer.hidden) return
    const opClass = `stator-flash--${patch.op}`
    ;(element as HTMLElement).classList.add('stator-flash', opClass)
    window.setTimeout(() => {
      ;(element as HTMLElement).classList.remove('stator-flash', opClass)
    }, FLASH_MS)
  })
}

if (!w.__statorInspectorMounted) {
  w.__statorInspectorMounted = true
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount)
  } else {
    mount()
  }
}
