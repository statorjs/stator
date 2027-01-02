import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Ballot from '../machines/ballot.ts'

/** The ballot as the visitor looking at it sees it. */
export const GET = defineRoute({
  machines: [Ballot],
  session: true,
  render: ({ Ballot: ballot }: any, request) =>
    html`<p>${read(ballot, (b: { hasVoted: (s: unknown) => boolean }) => (b.hasVoted(request.session) ? 'voted' : 'not yet'))}</p>`,
})
