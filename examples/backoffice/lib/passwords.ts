import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

/**
 * scrypt from node:crypto, with no dependency. The derivation is async: it is
 * called from the sign-in route, which already awaits the database, so it has
 * no reason to block the event loop.
 */

const derive = promisify(scrypt) as (password: string, salt: string, length: number) => Promise<Buffer>

export async function hashPassword(plaintext: string): Promise<{ salt: string; hash: string }> {
  const salt = randomBytes(16).toString('hex')
  return { salt, hash: (await derive(plaintext, salt, 64)).toString('hex') }
}

// Checked in place of a missing account, so a sign-in for an unknown email
// takes as long as one for a known email and the time says nothing.
const DECOY = hashPassword('decoy: matches no real password')

/** Whether the password is the one these credentials were made from. An
 *  account that does not exist still costs one derivation, and is false. */
export async function verifyPassword(
  plaintext: string,
  creds: { salt: string; hash: string } | undefined,
): Promise<boolean> {
  const { salt, hash } = creds ?? (await DECOY)
  const actual = await derive(plaintext, salt, 64)
  const expected = Buffer.from(hash, 'hex')
  const matched = actual.length === expected.length && timingSafeEqual(actual, expected)
  return creds !== undefined && matched
}
