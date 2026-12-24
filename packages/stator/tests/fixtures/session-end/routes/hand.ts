import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Board from '../machines/board.ts'
import Ping from '../machines/ping.ts'

// A page whose session machine a visitor sends to, which moves the board.
export const GET = defineRoute({
  machines: [Ping, Board],
  live: true,
  render: ({ PingMachine: ping }: any) =>
    html`<!doctype html><html><head><title>t</title></head><body><p>${read(ping, (p: any) => p.sent)}</p></body></html>`,
})
