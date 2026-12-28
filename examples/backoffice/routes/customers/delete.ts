import { defineApiRoute, formBody, formNumber } from '@statorjs/stator/server'
import * as v from 'valibot'
import { deleteCustomer } from '../../lib/customers.ts'
import { CustomerId } from '../../lib/schemas.ts'
import { attempt } from '../../lib/write.ts'
import EditorMachine from '../../machines/editor.ts'
import OrgCustomers from '../../machines/org-customers.ts'
import type { StaffClaims } from '../../machines/staff.ts'

/** Delete a customer. The id is the form's one field. */
export const POST = defineApiRoute({
  machines: [EditorMachine],
  body: formBody(v.object({ id: CustomerId }), { id: formNumber() }),
  handler: async (request, { dispatch }) => {
    const asked = await dispatch(EditorMachine, { type: 'CHANGE' })
    if (!asked.committed) return { refusal: asked.refusal }

    const org = request.claims<StaffClaims>()?.org ?? ''
    const result = await attempt(() => deleteCustomer(org, request.body.id))
    if ('refusal' in result) return result

    // The database has it, so the organisation's list is told. The event is
    // one only server code sends, and it goes for this person, so the list's
    // access rule is asked as it is for the page.
    await dispatch(OrgCustomers.at(org), { type: 'REMOVED', id: result.saved.id })

    await dispatch(EditorMachine, { type: 'WROTE', did: 'deleted', ...result.saved })
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
