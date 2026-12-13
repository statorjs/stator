import { defineRoute } from '@statorjs/stator/server'
import { html, read } from '@statorjs/stator/template'
import Board from '../../machines/board.ts'

export const GET = defineRoute({
  machines: [Board],
  live: true,
  render: ({ PresenceBoard: board }: any) => html`
    <html>
      <body>
        <p>Total: ${read(board, (b) => b.total)}</p>
      </body>
    </html>
  `,
})
