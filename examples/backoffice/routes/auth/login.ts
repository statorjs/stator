import { defineApiRoute } from '@statorjs/stator/server'
import * as v from 'valibot'
import { authenticate } from '../../lib/staff.ts'
import StaffMachine, { type StaffClaims } from '../../machines/staff.ts'

/**
 * Sign in. The password is checked here, because the check reads the
 * database and a route handler can await where a guard cannot. A wrong
 * password dispatches nothing, so the session never leaves `anonymous`. It is
 * answered with a refusal, which the sign-in form shows. The refusal names no
 * field: which of the two was wrong is not the visitor's to know.
 *
 * On success the machine is told who signed in, the same facts go into the
 * session's claims for the middleware, and the session id is rotated so a
 * cookie captured before sign-in is worth nothing.
 */
export const POST = defineApiRoute({
  machines: [StaffMachine],
  body: v.object({ email: v.string(), password: v.string() }),
  handler: async (request, { dispatch, rotateSession, setClaims }) => {
    const person = await authenticate(request.body.email, request.body.password)
    if (!person) {
      return {
        refusal: { code: 'bad-credentials', message: 'That email and password do not match an account.' },
      }
    }

    const claims: StaffClaims = {
      staffId: person.id,
      name: person.name,
      org: person.org,
      role: person.role,
    }
    await dispatch(StaffMachine, { type: 'SIGNED_IN', ...claims })
    setClaims(claims)
    rotateSession()
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
