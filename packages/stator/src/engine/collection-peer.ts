import type { CollectionPeer, CollectionSource } from './types.ts'

const peerViews = new WeakMap<CollectionSource, CollectionPeer<unknown>>()

/** A collection as `peers` hands it out: what it holds and its status, read
 *  live, with nothing that writes. One view per collection. */
export function collectionPeer(source: CollectionSource): CollectionPeer<unknown> {
  let view = peerViews.get(source)
  if (!view) {
    view = Object.freeze({
      get: (key: string) => source.get(key),
      keys: () => source.keys(),
      get ready() {
        return source.ready
      },
      get stale() {
        return source.stale
      },
    })
    peerViews.set(source, view)
  }
  return view
}

/** The collection peers of a def as the `peers` map holds them, by name. */
export function collectionPeersOf(def: {
  collectionPeers: readonly CollectionSource[]
}): Record<string, CollectionPeer<unknown>> {
  const out: Record<string, CollectionPeer<unknown>> = {}
  for (const c of def.collectionPeers) out[c.name] = collectionPeer(c)
  return out
}
