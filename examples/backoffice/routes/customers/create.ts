import { defineApiRoute, formBody, formBoolean, formNumber } from '@statorjs/stator/server'
import { insertCustomer } from '../../lib/customers.ts'
import { CustomerFields } from '../../lib/schemas.ts'
import { attempt } from '../../lib/write.ts'
import EditorMachine from '../../machines/editor.ts'
import OrgCustomers from '../../machines/org-customers.ts'
import type { StaffClaims } from '../../machines/staff.ts'

/**
 * Add a customer. The body is checked against the schema before this runs,
 * the editor machine says whether this person may write, and the insert is
 * awaited here. So one answer carries everything that can be wrong with the
 * form, an email the database already holds included.
 */
export const POST = defineApiRoute({
  machines: [EditorMachine],
  body: formBody(CustomerFields, { seats: formNumber(), active: formBoolean() }),
  handler: async (request, { dispatch }) => {
    const asked = await dispatch(EditorMachine, { type: 'CHANGE' })
    if (!asked.committed) return { refusal: asked.refusal }

    const org = request.claims<StaffClaims>()?.org ?? ''
    const result = await attempt(() => insertCustomer(org, request.body))
    if ('refusal' in result) return result

    // The database has it, so the organisation's list is told. The event is
    // one only server code sends, and it goes for this person, so the list's
    // access rule is asked as it is for the page.
    if (result.row) await dispatch(OrgCustomers.at(org), { type: 'SAVED', row: result.row })

    await dispatch(EditorMachine, { type: 'WROTE', did: 'created', ...result.saved })
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
