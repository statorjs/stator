import { type AnyMachineDef, collectionPeersOf, type PeerHelpers } from '../engine/index.ts'
import { getDispatchContext } from './dispatch-context.ts'

/**
 * Server-side resolver for an action/guard's `peers` helper. The engine is host-agnostic (it imports no
 * server module); the *server* supplies how peers are resolved — through the
 * active dispatch context's runtime, exactly as the POC did. A peer-free
 * machine never invokes this; a machine that dereferences peers outside an
 * active dispatch gets a clear error (matching prior behavior).
 */
export function serverReadsResolver(
  def: AnyMachineDef,
  /** The instance behind each peer that is named by a key, for this reader.
   *  It answers `undefined` for a key that names nothing. */
  keyed?: (name: string) => unknown,
): () => PeerHelpers {
  return () => {
    const dc = getDispatchContext()
    // A collection is the same in every session, so it needs no runtime.
    const collections = collectionPeersOf(def)
    if (!dc) {
      const peers = new Proxy({} as Record<string, unknown>, {
        get(_t, prop) {
          if (typeof prop === 'string' && Object.hasOwn(collections, prop)) return collections[prop]
          throw new Error(
            `stator: "${def.name}" accessed peers.${String(prop)} (helpers.peers) outside ` +
              `an active dispatch — actions/guards that use peers ` +
              `must run through store.processEvent(...), not a bare send.`,
          )
        },
      })
      return { peers }
    }
    const peers: Record<string, unknown> = { ...collections }
    for (const r of def.peers) {
      const proxy = dc.runtime.proxyFor(r.name)
      if (!proxy) {
        throw new Error(
          `stator: "${def.name}" declares "${r.name}" as a peer but it's not loaded ` +
            `in the active runtime — loadGraph(...) should pull it in transitively.`,
        )
      }
      peers[r.name] = proxy
    }
    for (const peer of def.keyedPeers) peers[peer.name] = keyed?.(peer.name)
    return { peers }
  }
}
