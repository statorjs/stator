import { collection } from '@statorjs/stator/collection'
import type { AirQuality, Forecast } from '../lib/open-meteo.ts'

/**
 * The forecasts every visitor reads, one record per place id, held once for
 * the whole process. A forecast is something the app is told and cannot
 * refuse, so it is a record in a collection and not state in a machine: the
 * `ForecastCache` machine decides when to fetch, and its effect writes here.
 *
 * A page binds the one record it shows. London's new forecast patches the
 * tiles that read London and nothing else.
 */

export interface PlaceData {
  status: 'ready' | 'error'
  forecast: Forecast | null
  aqi: AirQuality | null
  updatedAt: number
}

// The name is given as a type so a machine can name the collection in `peers`.
export const forecasts = collection<PlaceData, 'forecasts'>({ name: 'forecasts' })
