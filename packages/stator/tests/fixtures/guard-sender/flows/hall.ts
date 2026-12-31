import { defineFlow, to } from '../../../../src/engine/flow.ts'
import Archive from '../machines/archive.ts'
import Gate from '../machines/gate.ts'
import Hall from '../machines/hall.ts'

/** What a session's gate asks for is put to the hall, as whoever asked. */
export const rename = defineFlow({
  from: Gate,
  event: 'asked',
  send: (asked) => to(Hall, { type: 'RENAME', ...asked }),
})

/** The hall's news is noted one machine further on, still as whoever asked. */
export const note = defineFlow({
  from: Hall,
  event: 'renamed',
  send: (renamed) => to(Archive, { type: 'NOTE', ...renamed }),
})
