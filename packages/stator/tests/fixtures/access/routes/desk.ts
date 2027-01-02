import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Desk from '../machines/desk.ts'

/** Staff see their desk. Anyone else is shown the page without it. */
export const GET = defineRoute({
  machines: [Desk],
  live: true,
  render: ({ StaffDesk: desk }: any, request) =>
    html`<!doctype html><html><head><title>t</title></head><body>${
      request.canReach(desk)
        ? html`<p id="n">${read(desk, (d: any) => d.stamps)}</p>`
        : html`<p id="n">not yours</p>`
    }</body></html>`,
})
