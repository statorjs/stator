import { createActor } from '@statorjs/stator/machine'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Place } from '../lib/open-meteo.ts'
import WeatherMachine, { DEFAULT_PLACES, MAX_PLACES } from '../machines/weather.ts'

// Asserts against DEFAULT_PLACES, not the specific seed cities, so they keep
// passing when you change which locations the app ships with.
const start = () => createActor(WeatherMachine).start()
const sel = WeatherMachine.selectors
const ctx = (a: ReturnType<typeof start>) => a.getSnapshot().context
const first = DEFAULT_PLACES[0]!

// A synthetic place, deliberately not in the default set.
const berlin: Place = {
  name: 'Berlin', country: 'Germany', lat: 52.52, lon: 13.405, timezone: 'Europe/Berlin',
}
const BERLIN = '52.520_13.405'

describe('weather — places', () => {
  it('seeds the configured default places', () => {
    const w = start()
    assert.equal(sel.places(ctx(w)).length, DEFAULT_PLACES.length)
    assert.equal(sel.has(ctx(w))(first.id), true)
  })

  it('ADD_PLACE adds a new place and sends the page to it', () => {
    const w = start()
    const result = w.send({ type: 'ADD_PLACE', place: berlin })
    assert.equal(sel.place(ctx(w))(BERLIN)?.name, 'Berlin')
    assert.equal(result.navigate, `/place/${BERLIN}`)
  })

  it('ADD_PLACE of an existing place does not duplicate it, and still shows it', () => {
    const w = start()
    w.send({ type: 'ADD_PLACE', place: berlin })
    const again = w.send({ type: 'ADD_PLACE', place: berlin })
    assert.equal(sel.places(ctx(w)).filter((p) => p.name === 'Berlin').length, 1)
    assert.equal(again.navigate, `/place/${BERLIN}`)
  })

  it('REMOVE_PLACE of the place on screen sends the page to the first that is left', () => {
    const w = start()
    const result = w.send({ type: 'REMOVE_PLACE', id: first.id, viewing: first.id })
    assert.equal(sel.has(ctx(w))(first.id), false)
    assert.equal(result.navigate, `/place/${sel.places(ctx(w))[0]!.id}`)
  })

  it('REMOVE_PLACE of another place leaves the page where it is', () => {
    const w = start()
    const other = DEFAULT_PLACES[1]!
    const result = w.send({ type: 'REMOVE_PLACE', id: other.id, viewing: first.id })
    assert.equal(sel.has(ctx(w))(other.id), false)
    assert.equal(result.navigate, undefined)
  })

  it('REMOVE_PLACE always keeps at least one place', () => {
    const w = start()
    for (const p of [...sel.places(ctx(w))]) w.send({ type: 'REMOVE_PLACE', id: p.id, viewing: '' })
    assert.equal(sel.places(ctx(w)).length, 1)
  })

  it('ADD_PLACE stops at the cap, and does not send the page to a place it did not add', () => {
    const w = start()
    let last: ReturnType<typeof w.send> | undefined
    for (let i = 0; i < MAX_PLACES + 3; i++) {
      last = w.send({ type: 'ADD_PLACE', place: { ...berlin, name: `Place ${i}`, lat: i } })
    }
    assert.equal(sel.places(ctx(w)).length, MAX_PLACES)
    assert.equal(last?.navigate, undefined)
  })

  it('REVALIDATE asks about one of the visitor\'s own places, and no other', () => {
    const w = start()
    const asked: unknown[] = []
    w.on('REFRESH_REQUESTED', (e) => asked.push(e))
    w.send({ type: 'REVALIDATE', id: '10.000_10.000' })
    assert.equal(asked.length, 0)
    w.send({ type: 'REVALIDATE', id: first.id })
    assert.equal(asked.length, 1)
  })
})
