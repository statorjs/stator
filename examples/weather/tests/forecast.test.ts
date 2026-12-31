import { createActor } from '@statorjs/stator/machine'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import Forecast, { MIN_REFRESH_MS, type PlaceData } from '../machines/forecast.ts'

// The machine's rules, with no server and no fetch. What `load` and the
// timer do end to end is in pick-place.test.ts.
const data = (age: number): PlaceData => ({
  status: 'ready',
  forecast: null,
  aqi: null,
  updatedAt: Date.now() - age,
})
const start = (held?: PlaceData) => {
  const actor = createActor(Forecast).start()
  if (held) {
    actor.send({ type: 'POLL' })
    actor.send({ type: 'LOADED', data: held })
  }
  return actor
}
const state = (a: ReturnType<typeof start>) => a.getSnapshot().value

describe('forecast', () => {
  it('fetches on its own timer, and holds what came back', () => {
    const f = start()
    f.send({ type: 'POLL' })
    assert.deepEqual(state(f), ['fetching'])
    const fresh = data(0)
    f.send({ type: 'LOADED', data: fresh })
    assert.deepEqual(state(f), ['watching'])
    assert.equal(Forecast.selectors.data(f.getSnapshot().context), fresh)
  })

  it('does not fetch again for a visitor while what it holds is fresh', () => {
    const f = start(data(MIN_REFRESH_MS / 2))
    f.send({ type: 'REFRESH' })
    assert.deepEqual(state(f), ['watching'])
  })

  it('fetches again for a visitor once what it holds is stale', () => {
    const f = start(data(MIN_REFRESH_MS * 2))
    f.send({ type: 'REFRESH' })
    assert.deepEqual(state(f), ['fetching'])
  })

  it('takes one fetch at a time', () => {
    const f = start(data(MIN_REFRESH_MS * 2))
    f.send({ type: 'REFRESH' })
    f.send({ type: 'REFRESH' })
    f.send({ type: 'POLL' })
    assert.deepEqual(state(f), ['fetching'])
  })
})
