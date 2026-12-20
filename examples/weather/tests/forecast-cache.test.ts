import { createActor, type EffectInvocation } from '@statorjs/stator/machine'
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { forecasts, type PlaceData } from '../collections/forecasts.ts'
import ForecastCache from '../machines/forecast-cache.ts'

// REFRESH fires a fetch effect. Intercept it, so a test either ignores the
// fetch or runs it by hand. The guard reads the collection through `peers`,
// which a bare actor resolves with no server around it.
const start = (effects: EffectInvocation[] = []) =>
  createActor(ForecastCache, { onEffect: (e) => void effects.push(e) }).start()
const fetching = (a: ReturnType<typeof start>) =>
  ForecastCache.selectors.fetchingIds(a.getSnapshot().context)

const req = (id: string) => ({ id, lat: 0, lon: 0 })
const record = (updatedAt: number): PlaceData => ({
  status: 'ready',
  forecast: null,
  aqi: null,
  updatedAt,
})

describe('forecast-cache', () => {
  afterEach(() => {
    for (const key of forecasts.keys()) forecasts.delete(key)
  })

  it('REFRESH for a place with no record marks it fetching', () => {
    const c = start()
    c.send({ type: 'REFRESH', places: [req('p1')] })
    assert.deepEqual(fetching(c), ['p1'])
  })

  it('LOADED clears the fetching mark', () => {
    const c = start()
    c.send({ type: 'REFRESH', places: [req('p1'), req('p2')] })
    c.send({ type: 'LOADED', ids: ['p1'] })
    assert.deepEqual(fetching(c), ['p2'])
  })

  it('the policy guard drops a REFRESH for a place whose record is fresh', () => {
    forecasts.set('p1', record(Date.now()))
    const c = start()
    const result = c.send({ type: 'REFRESH', places: [req('p1')] })
    assert.equal(result.committed, false)
    assert.deepEqual(fetching(c), [])
  })

  it('a place whose record has gone stale is fetched again', () => {
    forecasts.set('p1', record(Date.now() - 60_000))
    const c = start()
    c.send({ type: 'REFRESH', places: [req('p1')] })
    assert.deepEqual(fetching(c), ['p1'])
  })

  it('a place already being fetched is not asked for twice', () => {
    const effects: EffectInvocation[] = []
    const c = start(effects)
    c.send({ type: 'REFRESH', places: [req('p1')] })
    c.send({ type: 'REFRESH', places: [req('p1')] })
    assert.equal(effects.length, 1)
  })

  it('the effect writes the record and reports the ids, even when the fetch fails', async () => {
    const effects: EffectInvocation[] = []
    const c = start(effects)
    c.send({ type: 'REFRESH', places: [req('p1')] })
    const realFetch = globalThis.fetch
    globalThis.fetch = () => Promise.reject(new Error('offline'))
    try {
      const done = await effects[0]!.run(new AbortController().signal)
      assert.deepEqual(done, { type: 'LOADED', ids: ['p1'] })
      assert.equal(forecasts.get('p1')?.status, 'error')
    } finally {
      globalThis.fetch = realFetch
    }
  })
})
