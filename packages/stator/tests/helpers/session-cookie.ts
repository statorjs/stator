import { appSecret } from '../../src/server/secret.ts'
import { sessionCookieValue } from '../../src/server/session.ts'

/**
 * The `Cookie` header for a session id, signed as the server signs it. A test
 * that names its own session id needs this: the server takes back only an id
 * it signed. A value read back out of a `Set-Cookie` is signed already and is
 * sent as it is. With no secret given it is the one an app started in this
 * process with none configured signs with.
 */
export function sidCookie(sid: string | undefined, secret: string = appSecret(undefined)): string {
  if (sid === undefined) throw new Error('sidCookie: no session id')
  return `stator_sid=${sid.includes('.') ? sid : sessionCookieValue(sid, secret)}`
}
