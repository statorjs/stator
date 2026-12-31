import type { LogLevel } from '../config.ts'
import type { SharedStore } from './shared-store.ts'
import type { Store } from './store.ts'

/**
 * Flat `createApp`/`createDevApp` keys that are no longer accepted, and where
 * each moved. A caller that passes one gets an error naming the new home
 * instead of a silently ignored option.
 */
const REMOVED_KEYS: Record<string, string> = {
  store: 'persistence.session',
  appStore: 'persistence.shared',
  sessionTtlSeconds: 'sessions.ttlSeconds',
  ssePingMs: 'realtime.pingMs',
  inspector: 'dev.inspector',
}

export interface NestedReads {
  persistence?: { session?: Store; shared?: SharedStore }
  sessions?: { ttlSeconds?: number; cookie?: { sameSite?: 'Lax' | 'Strict' } }
  realtime?: { pingMs?: number; offlineAfterMs?: number }
  dev?: { inspector?: boolean }
  logging?: { level?: LogLevel }
  trustedOrigins?: readonly string[]
  origin?: string
  host?: string
  secret?: string
  cors?: { origins?: readonly string[]; credentials?: boolean }
  caching?: { sMaxAge?: number; staleWhileRevalidate?: number } | false
}

/** The flat internal values `createApp`/`createDevApp` actually consume. */
export interface ResolvedAppConfig {
  session?: Store
  shared?: SharedStore
  sessionTtlSeconds?: number
  ssePingMs?: number
  offlineAfterMs?: number
  inspector?: boolean
  logLevel?: LogLevel
  trustedOrigins?: readonly string[]
  sameSite?: 'Lax' | 'Strict'
  origin?: string
  host?: string
  /** Signed-cookie signing key. `config.secret` ?? `STATOR_SECRET`. */
  secret?: string
  cors?: { origins: readonly string[]; credentials: boolean }
  /** Derived Cache-Control knobs; `false` disables emission entirely. */
  caching?: { sMaxAge?: number; staleWhileRevalidate?: number } | false
}

/**
 * Resolve the nested config into the flat values `createApp`/`createDevApp`
 * consume. Throws on a removed flat key, naming where it moved.
 */
export function resolveAppConfig(config: NestedReads): ResolvedAppConfig {
  const removed = Object.keys(REMOVED_KEYS).filter(
    (k) => (config as Record<string, unknown>)[k] !== undefined,
  )
  if (removed.length > 0) {
    throw new Error(
      'stator: these createApp/createDevApp options were removed in 3.0 — use the nested shape:\n' +
        removed.map((k) => `  ${k} → ${REMOVED_KEYS[k]}`).join('\n'),
    )
  }

  if ((config as { events?: { schemas?: unknown } }).events?.schemas !== undefined) {
    throw new Error(
      'stator: events.schemas was removed in 4.0. Every event of a defineMachine machine is ' +
        'declared in its events() map, so there is nothing left to switch on or off. Remove ' +
        'the key.',
    )
  }

  if ((config.persistence as { app?: unknown } | undefined)?.app !== undefined) {
    throw new Error(
      'stator: persistence.app was renamed in 4.0. Write persistence.shared: it holds the ' +
        'snapshots of shared machines that set persist: true.',
    )
  }

  return {
    session: config.persistence?.session,
    shared: config.persistence?.shared,
    sessionTtlSeconds: config.sessions?.ttlSeconds,
    ssePingMs: config.realtime?.pingMs,
    offlineAfterMs: config.realtime?.offlineAfterMs,
    inspector: config.dev?.inspector,
    logLevel: config.logging?.level,
    trustedOrigins: config.trustedOrigins,
    sameSite: config.sessions?.cookie?.sameSite,
    origin: config.origin,
    host: config.host,
    // The signing key: explicit config wins, else the env (loadable via .env).
    secret: config.secret ?? process.env.STATOR_SECRET,
    cors: config.cors
      ? {
          origins: config.cors.origins ?? config.trustedOrigins ?? [],
          credentials: config.cors.credentials ?? false,
        }
      : undefined,
    caching: config.caching,
  }
}
