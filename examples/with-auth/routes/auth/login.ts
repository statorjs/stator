import { defineApiRoute, safeLocalPath } from '@statorjs/stator/server'
import * as v from 'valibot'
import { findUserByEmail } from '../../lib/db.ts'
import { clearFailures, isLocked, recordFailure } from '../../lib/login-throttle.ts'
import AuthMachine from '../../machines/auth.ts'

/**
 * Login: credentials travel as a FORM (values → forms; events → intents),
 * and verification happens in AuthMachine's LOGIN guard — wrong password is
 * a guard drop, and there is no forgeable "set identity" event anywhere.
 *
 * On success we do three things: mirror a minimal identity into session CLAIMS
 * (so the machine-unaware middleware can gate the members' area — see
 * `middleware.ts`), rotate the session id (fixation defense), and bounce back
 * to wherever the visitor was headed (the `returnTo` the middleware stashed).
 *
 * A failure is answered with a refusal, which the sign-in form shows in place.
 * It names no field: which of the two was wrong is not the visitor's to know.
 */
export const POST = defineApiRoute({
  machines: [AuthMachine],
  body: v.object({ email: v.string(), password: v.string() }),
  handler: async (request, { dispatch, rotateSession, setClaims, cookies }) => {
    const { email, password } = request.body
    if (isLocked(email)) {
      return {
        refusal: {
          code: 'too-many-attempts',
          message: 'Too many wrong passwords for that email. Try again in 15 minutes.',
        },
      }
    }
    const { committed } = await dispatch(AuthMachine, { type: 'LOGIN', email, password })
    if (!committed) {
      // Guard drop = wrong credentials. No rotation, no claims for a failure.
      recordFailure(email)
      return {
        refusal: {
          code: 'bad-credentials',
          message: "That email/password combination didn't check out.",
        },
      }
    }

    // The claim is a PROJECTION of AuthMachine's truth, minted from the same DB
    // row the guard authenticated against — never from the client's event.
    clearFailures(email)
    const user = findUserByEmail(email)
    if (user) setClaims({ userId: user.id, role: user.role })
    rotateSession()

    // Return the visitor to the page that bounced them here, if any, and only
    // to a path on this site.
    const returnTo = cookies.get('returnTo')
    cookies.delete('returnTo', { path: '/' })
    const to = safeLocalPath(returnTo)
    return { directives: [{ type: 'navigate', to }] }
  },
})
