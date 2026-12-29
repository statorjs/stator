import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Machine from '../machines/staff.ts'

export const GET = defineRoute({
  machines: [Machine],
  live: true,
  render: ({ StaffMachine: m }: any) =>
    html`<!doctype html><html><head><title>t</title></head><body><p id="n">${read(m, (s: any) => s.notes)}</p></body></html>`,
})
