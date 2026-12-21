import { defineApiRoute } from '@statorjs/stator/server'
import { authenticate } from '../../lib/staff.ts'
import StaffMachine, { type StaffClaims } from '../../machines/staff.ts'

/**
 * Sign in. The password is checked here, because the check reads the
 * database and a route handler can await where a guard cannot. A wrong
 * password dispatches nothing, so the session never leaves `anonymous`.
 *
 * On success the machine is told who signed in, the same facts go into the
 * session's claims for the middleware, and the session id is rotated so a
 * cookie captured before sign-in is worth nothing.
 */
export const POST = defineApiRoute({
  machines: [StaffMachine],
  handler: async (request, { dispatch, rotateSession, setClaims }) => {
    const form = await request.formData()
    const person = await authenticate(String(form.get('email') ?? ''), String(form.get('password') ?? ''))
    if (!person) return { directives: [{ type: 'navigate', to: '/login?error=bad-credentials' }] }

    const claims: StaffClaims = { staffId: person.id, name: person.name, role: person.role }
    await dispatch(StaffMachine, { type: 'SIGNED_IN', ...claims })
    setClaims(claims)
    rotateSession()
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
