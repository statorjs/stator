import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { logger } from './logger.ts'

/**
 * The key the session cookie and signed cookies are signed with. An app that
 * faces the internet must be given one: with none, a client could send a
 * session id of its own making and be given a session under it.
 *
 * `configured` is `secret` in the config, or `STATOR_SECRET`.
 */

const NO_SECRET =
  'stator: no secret is set, and this app is running in production. The session cookie is ' +
  'signed with it, so the server takes back only a session id it issued. Set STATOR_SECRET ' +
  'in the environment this app runs in, to a long random string (32 characters or more), or ' +
  'set `secret` in stator.config.ts. `stator secret` prints one, and so does ' +
  '`openssl rand -base64 32`.'

let processSecret: string | undefined

/**
 * The secret for an app started with `createApp`. In production there must be
 * one, and the app does not start without it: a deploy that fails to boot is
 * seen, and one that runs unsigned is not. Anywhere else (a test, a preview on
 * a laptop) a secret is made for this process, so sessions last as long as it
 * does.
 */
export function appSecret(configured: string | undefined): string {
  if (configured !== undefined && configured !== '') return configured
  if (process.env.NODE_ENV === 'production') throw new Error(NO_SECRET)
  processSecret ??= randomBytes(32).toString('base64url')
  return processSecret
}

const said = new Set<string>()

/**
 * The secret for the dev server. With none configured, one is made the first
 * time and kept in `.stator/dev-secret`, so a session outlives a restart of
 * the dev server. The file is the project's own and is not committed.
 */
export function devSecret(configured: string | undefined, root: string): string {
  if (configured !== undefined && configured !== '') return configured
  const file = join(root, '.stator', 'dev-secret')
  let secret = existsSync(file) ? readFileSync(file, 'utf8').trim() : ''
  if (secret === '') {
    secret = randomBytes(32).toString('base64url')
    try {
      mkdirSync(join(root, '.stator'), { recursive: true })
      writeFileSync(file, `${secret}\n`, { mode: 0o600 })
    } catch {
      // A project that cannot be written to still runs, on a secret that
      // lasts for this process.
    }
  }
  if (!said.has(root)) {
    said.add(root)
    logger.info(
      'No secret is set, so the dev server signs sessions with one of its own, kept in ' +
        '.stator/dev-secret. Where this app is deployed it needs STATOR_SECRET, and will not ' +
        'start in production without it.',
    )
  }
  return secret
}
