import { defineFlow, to } from '../../../../src/engine/flow.ts'
import Board from '../machines/board.ts'
import Ping from '../machines/ping.ts'

/** A visitor's ping moves the board everybody shares. */
export const bump = defineFlow({
  from: Ping,
  event: 'pinged',
  send: (pinged) => to(Board, { type: 'BUMP', ...pinged }),
})
