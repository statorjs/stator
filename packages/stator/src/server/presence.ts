import { liveConnections } from './sse.ts'

/** One session's presence on one page. */
export interface PresenceEntry {
  /** The session. Server-side only: this is the credential. Never render it,
   *  never use it as a list key. */
  readonly sessionId: string
  /** The route's pattern, as discovery names it: `/r/:id`. */
  readonly route: string
  /** Path params of the page this session has open. */
  readonly params: Readonly<Record<string, string>>
  /** Live connections (tabs) this session holds on this route and params. */
  readonly connections: number
}

export interface PresenceFilter {
  /** Match one route pattern exactly. Omitted: every live route. */
  route?: string
  /** Match these param values. Omitted keys match anything. */
  params?: Readonly<Record<string, string>>
}

/** Which sessions have a live page open, read from the connection registry. */
export interface Presence {
  /**
   * Who is connected right now. One entry per (session, route, params): two
   * tabs on the same page are one entry with `connections: 2`. The query
   * string is not part of the key.
   *
   * Derived from the live connections at the moment of the call, so there is
   * no count to drift: a closed connection is gone from the next read. Only
   * `live: true` pages hold a connection, and a hidden tab lets go of its
   * connection after 30 seconds, so "connected" means "has the page in front
   * of them, or did within about 30 seconds".
   *
   * This process's connections only. Async so that a read across replicas
   * can stand behind the same signature.
   */
  sessions(filter?: PresenceFilter): Promise<PresenceEntry[]>
}

function matches(
  route: string,
  params: Readonly<Record<string, string>>,
  filter: PresenceFilter | undefined,
): boolean {
  if (!filter) return true
  if (filter.route !== undefined && filter.route !== route) return false
  for (const [key, value] of Object.entries(filter.params ?? {})) {
    if (params[key] !== value) return false
  }
  return true
}

export const presence: Presence = {
  async sessions(filter) {
    const entries = new Map<string, { -readonly [K in keyof PresenceEntry]: PresenceEntry[K] }>()
    for (const conn of liveConnections()) {
      if (!matches(conn.route, conn.params, filter)) continue
      // Params in a stable order, so the key does not depend on how the
      // router listed them.
      const names = Object.keys(conn.params).sort()
      const key = JSON.stringify([conn.sessionId, conn.route, names.map((n) => conn.params[n])])
      const entry = entries.get(key)
      if (entry) entry.connections++
      else {
        entries.set(key, {
          sessionId: conn.sessionId,
          route: conn.route,
          params: { ...conn.params },
          connections: 1,
        })
      }
    }
    return [...entries.values()]
  },
}
