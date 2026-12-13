import { defineRoute } from '../../../../src/server/routing.ts'
import { html, read } from '../../../../src/template/index.ts'
import Desk from '../machines/desk.ts'
import Plain from '../machines/plain.ts'

export const GET = defineRoute({
  machines: [Desk, Plain],
  render: ({ SchemaDesk: desk, PlainDesk: plain }: any) => html`
    <html>
      <body>
        <p id="desk">${read(desk, (d: any) => d.log)}</p>
        <p id="plain">${read(plain, (p: any) => p.log)}</p>
      </body>
    </html>
  `,
})
