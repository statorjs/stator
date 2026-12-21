import { randomUUID } from 'node:crypto'
import { defineApiRoute } from '@statorjs/stator/server'
import * as v from 'valibot'
import { createUser, findUserByEmail } from '../../lib/db.ts'
import { hashPassword } from '../../lib/passwords.ts'
import AuthMachine from '../../machines/auth.ts'

/** What the form must send. A field that fails is refused before the handler
 *  runs, and the form shows the message under that field. */
const Registration = v.object({
  email: v.pipe(
    v.string(),
    v.trim(),
    v.toLowerCase(),
    v.regex(/^\S+@\S+\.\S+$/, 'Enter an email address.'),
  ),
  name: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1, 'Choose a display name.'),
    v.maxLength(40, 'A display name fits in 40 characters.'),
  ),
  password: v.pipe(v.string(), v.minLength(8, 'A password needs at least 8 characters.')),
})

/**
 * Registration: HASH AT THE EDGE. The plaintext password exists only in
 * this handler's scope — it is hashed before anything else touches it, and
 * what enters the database (and later the LOGIN guard) is scrypt output.
 * After creating the account we log the new user in through the same
 * guarded LOGIN as everyone else, mirror the identity into session CLAIMS
 * (same projection as `login.ts`, for the middleware's edge admission), then
 * ROTATE the session id — the fixation defense: whatever id this browser had
 * while anonymous is now worthless.
 */
export const POST = defineApiRoute({
  machines: [AuthMachine],
  body: Registration,
  handler: async (request, { dispatch, rotateSession, setClaims }) => {
    const { email, name, password } = request.body
    if (findUserByEmail(email)) {
      return {
        refusal: {
          code: 'exists',
          issues: [
            { path: ['email'], message: 'An account with that email already exists. Sign in instead.' },
          ],
        },
      }
    }

    const { salt, hash } = hashPassword(password)
    createUser({ id: `u-${randomUUID()}`, email, name, pass_salt: salt, pass_hash: hash })

    await dispatch(AuthMachine, { type: 'LOGIN', email, password })
    const user = findUserByEmail(email)
    if (user) setClaims({ userId: user.id, role: user.role })
    rotateSession()
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
