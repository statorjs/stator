import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Countdown from '../machines/app-countdown.ts'

export const GET = defineRoute({
  machines: [Countdown],
  render: ({ AppCountdownMachine: countdown }: any) => html`
    <html>
      <body>
        <p>Status: ${read(countdown, (s) => s.status)}</p>
      </body>
    </html>
  `,
})
