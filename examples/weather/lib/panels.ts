import type { PlaceData } from '../machines/forecast.ts'
import type { Clock, Units } from '../machines/settings.ts'
import {
  aqiInfo,
  cardinal,
  conditionLabel,
  hhmm,
  moonPath,
  moonPhase,
  sceneKind,
  sunArc,
  uvAdvice,
  uvRating,
  weatherIconSvg,
} from './open-meteo.ts'

/**
 * The tile view-models: plain functions from a place's forecast record and
 * the visitor's settings to what a tile shows. A template joins the two at
 * the binding, `read([forecast, settings], (f, s) => panelVM(f.data, s).temp)`, so
 * a tile re-runs when its own record changes or the visitor's units do, and
 * for nothing else.
 */

/** The part of the settings a view-model formats with. */
export interface Format {
  units: Units
  clock: Clock
}

// ---- Formatting (unit/clock aware) --------------------------------------
const fmtTemp = (t: number | null | undefined, units: Units): string => {
  if (t == null) return '—'
  return units === 'imperial' ? `${Math.round(t * (9 / 5) + 32)}°` : `${Math.round(t)}°`
}

const fmtWind = (kmh: number | null | undefined, units: Units): string => {
  if (kmh == null) return '—'
  return units === 'imperial' ? `${Math.round(kmh * 0.621371)}` : `${Math.round(kmh)}`
}

const fmtPrecip = (mm: number | null | undefined, units: Units): string => {
  if (mm == null) return '—'
  return units === 'imperial' ? (mm * 0.0393701).toFixed(2) : mm.toFixed(1)
}

const windUnit = (units: Units): string => (units === 'imperial' ? 'mph' : 'km/h')
const precipUnit = (units: Units): string => (units === 'imperial' ? 'in' : 'mm')

/** Reformat a 24h "HH:MM" into the chosen clock — exercises the Settings.clock
 *  toggle end-to-end (server-canonical, synced across tabs). */
const fmtClock = (hm: string, clock: Clock): string => {
  if (clock === '24h' || !/^\d{2}:\d{2}$/.test(hm)) return hm
  const [h, m] = hm.split(':').map(Number) as [number, number]
  const ap = h >= 12 ? 'pm' : 'am'
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${ap}`
}

/** Everything one city panel renders, computed for a single place id. The whole
 *  panel (hero + every tile) is per-location, so the Panorama slides between
 *  complete pages. */
export interface PanelVM {
  status: 'loading' | 'ready' | 'error'
  scene: string
  temp: string
  cond: string
  feels: string
  wind: string
  gust: string
  windUnit: string
  cardinal: string
  dir: number
  windTransform: string
  humidity: number | string
  uv: number | string
  uvRating: string
  uvAdvice: string
  aqi: number | string
  aqiLabel: string
  aqiColor: string
  aqiTextColor: string
  aqiAdvice: string
  aqiPollutant: string
  precip: string
  precipUnit: string
  pressure: number | string
  sunrise: string
  sunset: string
  sunPath: string
  sunX: number
  sunY: number
  moonName: string
  moonIllumPct: number
  moonPath: string
}

export const panelVM = (data: PlaceData | undefined, { units, clock }: Format): PanelVM => {
  const c = data?.forecast?.current ?? null
  const day0 = data?.forecast?.daily?.[0] ?? null
  const aq = data?.aqi ?? null
  const aqInfo = aq ? aqiInfo(aq.aqi) : null
  const sun = day0 && c ? sunArc(day0.sunrise, day0.sunset, c.time) : null
  const moon = moonPhase(Date.now())
  return {
    status: data?.status ?? 'loading',
    scene: c ? sceneKind(c.code, c.isDay) : 'cloudy-day',
    temp: fmtTemp(c?.temp, units),
    cond: c ? conditionLabel(c.code) : '',
    feels: fmtTemp(c?.feels, units),
    wind: fmtWind(c?.wind, units),
    gust: fmtWind(c?.gust, units),
    windUnit: windUnit(units),
    cardinal: c ? cardinal(c.dir) : '—',
    dir: c?.dir ?? 0,
    windTransform: `rotate(${c ? (c.dir + 180) % 360 : 0} 12 12)`,
    humidity: c?.humidity ?? '—',
    uv: c?.uv ?? '—',
    uvRating: c ? uvRating(c.uv) : '—',
    uvAdvice: c ? uvAdvice(c.uv) : '',
    aqi: aq?.aqi ?? '—',
    aqiLabel: aqInfo?.label ?? '—',
    aqiColor: aqInfo?.color ?? '#647687',
    aqiTextColor: aqInfo?.textColor ?? '#fff',
    aqiAdvice: aqInfo?.advice ?? '',
    aqiPollutant: aq?.pollutant ?? '',
    precip: fmtPrecip(c?.precip, units),
    precipUnit: precipUnit(units),
    pressure: c?.pressure ?? '—',
    sunrise: day0 ? fmtClock(hhmm(day0.sunrise), clock) : '—',
    sunset: day0 ? fmtClock(hhmm(day0.sunset), clock) : '—',
    sunPath: sun && !sun.polar ? sun.progressPath : '',
    sunX: sun ? sun.sx : 64,
    sunY: sun ? sun.sy : 44,
    moonName: moon.name,
    moonIllumPct: Math.round(moon.illum * 100),
    moonPath: moonPath(moon.illum, moon.waxing),
  }
}

// ---- Forecast rows (separate from the scalar VM so a scalar read doesn't
//      rebuild these arrays) ------------------------------------------------
export interface HourRow {
  time: string
  temp: string
  precip: string
  rain: string
  icon: string
}
export interface DayRow {
  day: string
  date: string
  hi: string
  lo: string
  precip: string
  rain: string
  icon: string
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const weekdayOf = (dateStr: string, i: number): string => {
  if (i === 0) return 'Today'
  const wd = new Date(`${dateStr}T12:00:00`).getDay()
  return WEEKDAYS[wd] ?? dateStr
}
/** Only surface a meaningful chance of precipitation; dry hours/days stay blank. */
const pop = (prob: number): string => (prob >= 15 ? `${prob}%` : '')
/** Expected precipitation amount, unit-aware — blank below a meaningful trace. */
const rainAmt = (mm: number | null | undefined, units: Units): string => {
  if (mm == null || mm < 0.1) return ''
  return units === 'imperial' ? `${(mm * 0.0393701).toFixed(2)} in` : `${mm.toFixed(1)} mm`
}
/** Rough day/night for an hour label, for the glyph (no per-hour is_day field). */
const hourIsDay = (time: string): boolean => time >= '07:00' && time <= '19:00'

export const hourlyVM = (data: PlaceData | undefined, { units, clock }: Format): HourRow[] =>
  (data?.forecast?.hourly ?? []).slice(0, 24).map((h, i) => ({
    time: i === 0 ? 'Now' : fmtClock(h.time, clock),
    temp: fmtTemp(h.temp, units),
    precip: pop(h.precipProb),
    rain: rainAmt(h.precip, units),
    icon: weatherIconSvg(h.code, hourIsDay(h.time)),
  }))

export const dailyVM = (data: PlaceData | undefined, { units }: Format): DayRow[] =>
  (data?.forecast?.daily ?? []).map((d, i) => ({
    day: weekdayOf(d.date, i),
    date: d.date.slice(8, 10),
    hi: fmtTemp(d.tmax, units),
    lo: fmtTemp(d.tmin, units),
    // Daily shows a dash for dry days (the aligned column reads cleaner than a
    // blank); the denser hourly strip stays blank via `pop`.
    precip: d.precipProb >= 15 ? `${d.precipProb}%` : '—',
    rain: rainAmt(d.precipSum, units),
    icon: weatherIconSvg(d.code, true),
  }))
