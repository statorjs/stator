/**
 * One order for the two channels that patch a live page.
 *
 * A live page is patched by its event stream and by the answers to its own
 * dispatches. The server diffs both against one baseline, in one order, and
 * numbers them: each message carries the `stream` it belongs to (one live
 * connection) and its `seq` on that stream. The two channels are separate
 * sockets, so a browser can receive a later message first. This module
 * applies them in the numbered order and holds one that arrives early.
 *
 * A message with no `stream` belongs to no live connection (a page that is
 * not live, an API route's answer, a heartbeat) and is applied at once.
 *
 * The page runtime and the island bundle each carry a copy of this module,
 * so the state lives on `window`, where both copies find the same one.
 */

/** The fields of an envelope that place it. */
export interface Placed {
  stream?: string
  seq?: number
}

interface Held {
  stream: string
  seq: number
  run: () => void
  done: () => void
}

interface OrderState {
  /** The live connection whose numbering is being followed. */
  stream: string | undefined
  /** The `seq` to apply next on that stream. */
  next: number
  /** Streams this page has moved on from. A message of one is dropped: the
   *  connection that replaced it began with the page's current values. */
  past: string[]
  held: Held[]
  timer: ReturnType<typeof setTimeout> | undefined
  /** Rebuild the live connection. Set by the page runtime. */
  resync: (() => void) | undefined
}

/** How long a message may wait for the ones numbered before it. Past this
 *  the page stops waiting and resyncs. */
export const HOLD_MS = 5000

const PAST_KEPT = 8

const fresh = (): OrderState => ({
  stream: undefined,
  next: 0,
  past: [],
  held: [],
  timer: undefined,
  resync: undefined,
})

let own: OrderState | undefined

export function orderState(): OrderState {
  if (typeof window === 'undefined') {
    own ??= fresh()
    return own
  }
  const w = window as { __statorOrder?: OrderState }
  w.__statorOrder ??= fresh()
  return w.__statorOrder
}

/** Forget everything. For tests, and for a page runtime that starts over. */
export function resetOrder(): void {
  const o = orderState()
  if (o.timer !== undefined) clearTimeout(o.timer)
  for (const h of o.held) h.done()
  Object.assign(o, fresh(), { resync: o.resync })
}

/**
 * Apply `run` at the envelope's place in its stream's order. Resolves once
 * `run` has been called, or once the message is known to be one the page no
 * longer needs. `live` says the envelope came over the event stream, which
 * is the only channel that can introduce a new stream.
 */
export function inOrder(envelope: Placed, live: boolean, run: () => void): Promise<void> {
  const { stream, seq } = envelope
  if (stream === undefined || seq === undefined) {
    run()
    return Promise.resolve()
  }
  const o = orderState()
  if (live && stream !== o.stream) begin(o, stream, seq)
  return new Promise((done) => {
    if (stream === o.stream) {
      if (seq < o.next) return done()
      if (seq === o.next) {
        step(o, run)
        done()
        drain(o)
        return
      }
    } else if (o.past.includes(stream)) {
      return done()
    }
    // Early on the current stream, or an answer that names a connection whose
    // first message has not arrived yet.
    o.held.push({ stream, seq, run, done })
    if (o.timer === undefined) o.timer = setTimeout(() => expire(o), HOLD_MS)
  })
}

/** Follow a new live connection, starting at its first message. */
function begin(o: OrderState, stream: string, seq: number): void {
  if (o.stream !== undefined) {
    o.past.push(o.stream)
    if (o.past.length > PAST_KEPT) o.past.shift()
  }
  o.stream = stream
  o.next = seq
  const kept: Held[] = []
  for (const h of o.held) {
    if (h.stream === stream) kept.push(h)
    else h.done()
  }
  o.held = kept
  settle(o)
}

function step(o: OrderState, run: () => void): void {
  o.next++
  try {
    run()
  } catch (err) {
    console.error('stator: applying a message failed', err)
  }
}

/** Apply every held message whose turn has come. */
function drain(o: OrderState): void {
  for (;;) {
    const i = o.held.findIndex((h) => h.stream === o.stream && h.seq <= o.next)
    const h = o.held[i]
    if (!h) break
    o.held.splice(i, 1)
    if (h.seq === o.next) step(o, h.run)
    h.done()
  }
  settle(o)
}

function settle(o: OrderState): void {
  if (o.held.length === 0 && o.timer !== undefined) {
    clearTimeout(o.timer)
    o.timer = undefined
  }
}

/** The messages being waited for did not come. What is held is dropped, and
 *  a rebuilt connection brings the page to the server's current values. */
function expire(o: OrderState): void {
  o.timer = undefined
  if (o.held.length === 0) return
  const held = o.held
  o.held = []
  for (const h of held) h.done()
  console.warn('stator: a live update did not arrive in order — resyncing')
  o.resync?.()
}
