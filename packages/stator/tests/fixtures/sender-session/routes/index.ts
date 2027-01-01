import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Ballot from '../machines/ballot.ts'
import Visitor from '../machines/visitor.ts'

export const GET = defineRoute({
  machines: [Ballot, Visitor],
  render: ({ Ballot: ballot }: any) =>
    html`<html><body><p>${read(ballot, (b: { votes: number }) => b.votes)}</p></body></html>`,
})
