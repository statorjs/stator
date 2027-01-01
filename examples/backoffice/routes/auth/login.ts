import { defineApiRoute, system } from '@statorjs/stator/server'
import * as v from 'valibot'
import { authenticate, noteSignIn } from '../../lib/staff.ts'
import OrgAudit from '../../machines/org-audit.ts'
import type { StaffClaims } from '../../machines/staff.ts'

/**
 * Sign in. The password is checked here, because the check reads the
 * database and a route handler can await where a guard cannot. A wrong
 * password dispatches nothing, so the session never leaves `anonymous`. It is
 * answered with a refusal, which the sign-in form shows. The refusal names no
 * field: which of the two was wrong is not the visitor's to know.
 *
 * On success the claims are set, and the session id is rotated so a cookie
 * captured before sign-in is worth nothing. The session's machine is told
 * who signed in by a rule that hears the claims change.
 */
export const POST = defineApiRoute({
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
    // The claims are the whole of it. A rule in flows/office.ts hears them
    // change and tells the session's machine, so nothing here has an order
    // to get wrong.
    setClaims(claims)
    rotateSession()
    // The sign-in is written to the audit table here, where the database can
    // be awaited, and the organisation's log is shown the row.
    const entry = await noteSignIn(person)
    await dispatch(OrgAudit.at(person.org), { type: 'NOTED', entry }, { as: system })
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
