import { defineApiRoute } from '@statorjs/stator/server'
import * as v from 'valibot'
import OwnerMachine, { type OwnerClaims } from '../../machines/owner.ts'

/** Login, the with-auth shape: credentials as a form, verification in the
 *  LOGIN guard, session rotation on success (fixation defense). The claim
 *  is what the outbox's access rule reads. A wrong password is answered
 *  with a refusal, which the sign-in form shows. */
export const POST = defineApiRoute({
  machines: [OwnerMachine],
  body: v.object({ password: v.string() }),
  handler: async (request, { dispatch, rotateSession, setClaims }) => {
    const { committed } = await dispatch(OwnerMachine, { type: 'LOGIN', password: request.body.password })
    if (!committed) return { refusal: { code: 'bad-password', message: 'Wrong password.' } }
    setClaims({ owner: true } satisfies OwnerClaims)
    rotateSession()
    return { directives: [{ type: 'navigate', to: '/admin' }] }
  },
})
