import { defineFlow, to } from '@statorjs/stator/server'
import Forecast from '../machines/forecast.ts'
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

/** A visitor asked for one of their places to be fetched again. That
 *  place's forecast is asked, and decides for itself whether it is stale
 *  enough. This is the only road a browser has to a forecast machine. */
export const refreshForecast = defineFlow({
  from: WeatherMachine,
  event: 'REFRESH_REQUESTED',
  send: (requested) => to(Forecast.at(requested.id), { type: 'REFRESH' }),
})
