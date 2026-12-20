import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { PlaceData } from '../collections/forecasts.ts'
import { dailyVM, hourlyVM, panelVM } from '../lib/panels.ts'

// The view-models are plain functions of a place's record and the visitor's
// settings: no machine to start and nothing to stub.

const placeData: PlaceData = {
  status: 'ready',
  updatedAt: 1_000,
  forecast: {
    timezone: 'Europe/London',
    current: { time: '2026-07-17T12:00', code: 0, isDay: true, temp: 20, feels: 19, humidity: 55, precip: 0, wind: 18, gust: 30, dir: 90, pressure: 1013, uv: 6 },
    hourly: [
      { time: '12:00', code: 0, temp: 20, humidity: 55, precipProb: 0, precip: 0, wind: 18, dir: 90 },
      { time: '13:00', code: 61, temp: 19, humidity: 60, precipProb: 40, precip: 0.5, wind: 20, dir: 95 },
    ],
    daily: [
      { date: '2026-07-17', code: 0, tmax: 24, tmin: 14, precipProb: 20, precipSum: 1.2, windMax: 25, gustMax: 35, dir: 90, sunrise: '2026-07-17T05:00', sunset: '2026-07-17T21:00', uvMax: 6 },
    ],
  },
  aqi: { aqi: 15, category: 'Good', pollutant: 'PM2.5' },
}

type Units = 'metric' | 'imperial'
type Clock = '12h' | '24h'

const panel = (opts: { units?: Units; clock?: Clock; data?: PlaceData | undefined } = {}) =>
  panelVM('data' in opts ? opts.data : placeData, {
    units: opts.units ?? 'metric',
    clock: opts.clock ?? '24h',
  })

describe('panels — panel view-model', () => {
  it('formats metric by default', () => {
    const vm = panel()
    assert.equal(vm.status, 'ready')
    assert.equal(vm.temp, '20°')
    assert.equal(vm.cond, 'Clear')
    assert.equal(vm.scene, 'clear-day')
    assert.equal(vm.wind, '18')
    assert.equal(vm.windUnit, 'km/h')
    assert.equal(vm.cardinal, 'E') // 90°
  })

  it('converts to imperial when units=imperial', () => {
    const vm = panel({ units: 'imperial' })
    assert.equal(vm.temp, '68°') // 20°C -> 68°F
    assert.equal(vm.windUnit, 'mph')
  })

  it('reformats the sun times to a 12h clock', () => {
    const vm = panel({ clock: '12h' })
    assert.equal(vm.sunrise, '5:00 am')
    assert.equal(vm.sunset, '9:00 pm')
  })

  it('yields a loading VM when the place has no record yet', () => {
    const vm = panel({ data: undefined })
    assert.equal(vm.status, 'loading')
    assert.equal(vm.temp, '—')
  })
})

describe('panels — forecast rows', () => {
  const format = { units: 'metric', clock: '24h' } as const

  it('hourlyVM labels the first hour Now and shows a meaningful pop', () => {
    const rows = hourlyVM(placeData, format)
    assert.equal(rows[0]?.time, 'Now')
    assert.equal(rows[0]?.temp, '20°')
    assert.equal(rows[1]?.precip, '40%')
  })

  it('dailyVM labels the first day Today', () => {
    const rows = dailyVM(placeData, format)
    assert.equal(rows[0]?.day, 'Today')
    assert.equal(rows[0]?.hi, '24°')
    assert.equal(rows[0]?.lo, '14°')
  })

  it('a place with no record has no rows', () => {
    assert.deepEqual(hourlyVM(undefined, format), [])
    assert.deepEqual(dailyVM(undefined, format), [])
  })
})
