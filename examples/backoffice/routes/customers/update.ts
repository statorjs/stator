import { defineApiRoute, formBody, formBoolean, formNumber } from '@statorjs/stator/server'
import { updateCustomer } from '../../lib/customers.ts'
import { CustomerEdit } from '../../lib/schemas.ts'
import { attempt } from '../../lib/write.ts'
import EditorMachine from '../../machines/editor.ts'
import OrgCustomers from '../../machines/org-customers.ts'
import type { StaffClaims } from '../../machines/staff.ts'

/**
 * Save an edit to a customer. Refused in the form for the same three reasons
 * as a new customer, and for a fourth: the row was deleted while the form was
 * open.
 */
export const POST = defineApiRoute({
  machines: [EditorMachine],
  body: formBody(CustomerEdit, { id: formNumber(), seats: formNumber(), active: formBoolean() }),
  handler: async (request, { dispatch }) => {
    const asked = await dispatch(EditorMachine, { type: 'CHANGE' })
    if (!asked.committed) return { refusal: asked.refusal }

    const { id, ...fields } = request.body
    const org = request.claims<StaffClaims>()?.org ?? ''
    const result = await attempt(() => updateCustomer(org, id, fields))
    if ('refusal' in result) return result

    // The database has it, so the organisation's list is told. The event is
    // one only server code sends, and it goes for this person, so the list's
    // access rule is asked as it is for the page.
    if (result.row) await dispatch(OrgCustomers.at(org), { type: 'SAVED', row: result.row })

    await dispatch(EditorMachine, { type: 'WROTE', did: 'updated', ...result.saved })
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
