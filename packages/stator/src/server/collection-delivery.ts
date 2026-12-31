import type { Collection, CollectionChange } from '../collection/collection.ts'
import { scopedLogger } from './logger.ts'

/**
 * One listener per collection, however many parties care about it. A change
 * is told to the flows that hear it first, and then every live page
 * is told once: of the collection's change and of the machines that moved
 * because of it, in one message. Two listeners, one for machines and one for
 * pages, would send a page two messages for one change.
 *
 * The machine store and the SSE layer each register their half here. Neither
 * imports the other.
 */

const log = scopedLogger('collection')

/** What delivering to machines gave: the machines that committed, their
 *  persistence, and the machines whose selectors read the collection. */
export interface MachineDelivery {
  touched: ReadonlySet<string>
  settled: Promise<void>
  readers: readonly string[]
}

type MachineHandler = (change: CollectionChange) => MachineDelivery

/** Tells live pages. `change` is `null` when only machines moved. `readers`
 *  did not move, and what their selectors derive from the collection did. */
type PageHandler = (
  collection: Collection<unknown>,
  change: CollectionChange | null,
  touched: ReadonlySet<string>,
  readers: readonly string[],
) => Promise<void> | void

const machineHandlers = new WeakMap<Collection<unknown>, MachineHandler>()
const watched = new WeakSet<Collection<unknown>>()
let pageHandler: PageHandler | null = null

export function setPageHandler(handler: PageHandler): void {
  pageHandler = handler
}

/** Start listening to a collection. Idempotent. */
export function watchCollection(collection: Collection<unknown>): void {
  if (watched.has(collection)) return
  watched.add(collection)
  collection.subscribe((change) => {
    void announce(collection, change)
  })
}

/**
 * Register what tells the app's machines of a collection's change. A collection has one
 * handler: a store built later, as dev builds one on an edit, takes the place
 * of the one before it, whose machines are gone.
 */
export function setMachineHandler(collection: Collection<unknown>, handler: MachineHandler): void {
  machineHandlers.set(collection, handler)
  watchCollection(collection)
}

async function announce(collection: Collection<unknown>, change: CollectionChange): Promise<void> {
  try {
    const delivery = machineHandlers.get(collection)?.(change)
    if (delivery) await delivery.settled
    await pageHandler?.(collection, change, delivery?.touched ?? new Set(), delivery?.readers ?? [])
  } catch (err) {
    log.error({ collection: collection.name, err: String(err) }, 'collection delivery failed')
  }
}

/**
 * Deliver what a collection already holds to its machines: every key, as
 * changed. For a store whose machines were built after the records arrived.
 * Pages are told of the machines that moved and of nothing else, since the
 * collection itself did not change.
 */
export async function announceExisting(collection: Collection<unknown>): Promise<void> {
  const handler = machineHandlers.get(collection)
  if (!handler) return
  const delivery = handler({ changed: collection.keys(), removed: [], status: false })
  await delivery.settled
  if (delivery.touched.size > 0) await pageHandler?.(collection, null, delivery.touched, [])
}
