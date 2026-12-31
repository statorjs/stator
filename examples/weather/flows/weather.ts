import { defineFlow, to } from '@statorjs/stator/server'
import ForecastCache from '../machines/forecast-cache.ts'
import SearchMachine from '../machines/search.ts'
import WeatherMachine from '../machines/weather.ts'

/** The place a visitor picked from their search results is added to their
 *  own list. Both machines are the visitor's, so it goes to the session that
 *  picked and to no other. A pick that named no result adds nothing. */
export const addPickedPlace = defineFlow({
  from: SearchMachine,
  event: 'PICKED',
  when: (picked) => picked.place,
  send: (_picked, _helpers, place) => to(WeatherMachine, { type: 'ADD_PLACE', place }),
})

/** A visitor's places are due a look. The one cache everybody shares is
 *  asked, and decides for itself whether anything is stale enough to fetch.
 *  This is the only road a browser has to the cache. */
export const refreshForecasts = defineFlow({
  from: WeatherMachine,
  event: 'REFRESH_REQUESTED',
  send: (requested) => to(ForecastCache, { type: 'REFRESH', ...requested }),
})
