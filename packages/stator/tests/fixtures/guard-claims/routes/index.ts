import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Desk from '../machines/desk.ts'

export const GET = defineRoute({
  machines: [Desk],
  render: ({ DeskMachine: desk }: any) =>
    html`<!doctype html><html><head><title>t</title></head><body><p>saves ${read(desk, (d: any) => d.saves)} exports ${read(desk, (d: any) => d.exports)}</p></body></html>`,
})
