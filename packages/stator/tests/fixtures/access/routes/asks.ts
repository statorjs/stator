import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Staff from '../machines/staff.ts'

// A page that asks before it reads, and sends anyone else to sign in.
export const GET = defineRoute({
  machines: [Staff],
  live: true,
  render: (ctx: any, request, [staff]) => {
    if (!request.canReach(staff)) return ctx.response.redirect('/open', 303)
    return html`<!doctype html><html><head><title>t</title></head><body><p id="n">${read(staff, (s: any) => s.notes)}</p></body></html>`
  },
})
