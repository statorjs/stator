import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Staff, { type Claims } from '../machines/staff.ts'

// One page for guests and staff. It names the staff machine for both and
// reads it only for staff.
export const GET = defineRoute({
  machines: [Staff],
  live: true,
  render: ({ StaffMachine: staff }: any, request) => {
    const isStaff = request.claims<Claims>()?.role === 'staff'
    return html`<!doctype html><html><head><title>t</title></head><body>
${isStaff ? html`<p id="n">${read(staff, (s: any) => s.notes)}</p>` : html`<p id="guest">Sign in</p>`}
</body></html>`
  },
})
