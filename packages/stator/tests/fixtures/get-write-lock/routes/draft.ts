import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Draft from '../machines/draft.ts'

export const GET = defineRoute({
  machines: [Draft],
  render: ({ DraftMachine: draft }: any) => html`
    <html>
      <body>
        <p>Count: ${read(draft, (s) => s.count)}</p>
      </body>
    </html>
  `,
})
