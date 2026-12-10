import { defineRoute } from '../../../../src/server/routing.ts'
import { on } from '../../../../src/template/directives/on.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Prefs from '../machines/prefs.ts'

export const GET = defineRoute({
  machines: [Prefs],
  render: ({ PrefsMachine: prefs }: any) => html`
    <html>
      <body>
        <p>Theme: ${read(prefs, (p) => p.theme)}</p>
        <button ${on('click', () => prefs.send({ type: 'SET', theme: 'dark' }))}>Dark</button>
      </body>
    </html>
  `,
})
