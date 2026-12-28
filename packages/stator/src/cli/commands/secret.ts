import { randomBytes } from 'node:crypto'

/**
 * `stator secret`: print a new secret, and nothing else. It is for
 * `STATOR_SECRET` where the app is deployed, or `.env.local` on a machine. It
 * writes no file, so a secret never lands somewhere that is committed.
 */
export async function run(): Promise<void> {
  process.stdout.write(`${randomBytes(32).toString('base64url')}\n`)
}
