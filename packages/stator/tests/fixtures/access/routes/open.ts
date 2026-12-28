import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Machine from '../machines/open.ts'

export const GET = defineRoute({
  machines: [Machine],
  live: true,
  render: ({ OpenMachine: m }: any) =>
    html`<!doctype html><html><head><title>t</title></head><body><p id="n">${read(m, (s: any) => s.count)}</p></body></html>`,
})
