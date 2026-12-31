import { defineFlow, to } from '@statorjs/stator/server'
import DeskMachine from '../machines/desk.ts'
import RosterMachine from '../machines/roster.ts'

// The desk is each visitor's own, and the roster is the one everybody
// shares. The desk reads the roster to decide what it may allow, and these
// flows carry what it allowed back to the roster. Neither machine is told
// about the other half here, so the roster never imports the desk.

/** A party the desk accepted is written on the roster. */
export const record = defineFlow({
  from: DeskMachine,
  event: 'REGISTERED',
  send: (registered) => to(RosterMachine, { type: 'RECORD', ...registered }),
})

/** A change to a party's details. */
export const amend = defineFlow({
  from: DeskMachine,
  event: 'UPDATED',
  send: (updated) => to(RosterMachine, { type: 'AMEND', ...updated }),
})

/** A change to how many seats a party holds. */
export const resize = defineFlow({
  from: DeskMachine,
  event: 'SEATS_CHANGED',
  send: (changed) => to(RosterMachine, { type: 'RESIZE', ...changed }),
})

/** A party taken off the roster. */
export const drop = defineFlow({
  from: DeskMachine,
  event: 'REMOVED',
  send: (removed) => to(RosterMachine, { type: 'DROP', ...removed }),
})
