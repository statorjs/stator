import { createActor } from '@statorjs/stator/machine'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import SettingsMachine, { DEFAULT_CLOCK, DEFAULT_UNITS } from '../machines/settings.ts'

// These assert against the exported defaults, not the
// literal 'metric'/'24h' — so they keep passing when you change the app's
// starting preferences in settings.ts.
const start = () => createActor(SettingsMachine).start()
const ctx = (a: ReturnType<typeof start>) => a.getSnapshot().context

describe('settings', () => {
  it('starts at the configured defaults', () => {
    const s = start()
    assert.equal(ctx(s).units, DEFAULT_UNITS)
    assert.equal(ctx(s).clock, DEFAULT_CLOCK)
  })


  // A value that is not one of the two never reaches the machine: the
  // event's schema refuses it at the wire (tests/pick-place.test.ts).
  it('SET_UNITS changes the units', () => {
    const s = start()
    const other = DEFAULT_UNITS === 'metric' ? 'imperial' : 'metric'
    s.send({ type: 'SET_UNITS', units: other })
    assert.equal(ctx(s).units, other)
  })

})
