// Type-level tests for the collection entry point. Checked by `tsc --noEmit`.
import { type Collection, collection, type Entry } from '../src/collection/index.ts'

type Forecast = { temp: number }
const forecasts = collection<Forecast>({ name: 'forecasts-types' })

const value: Forecast | undefined = forecasts.get('london')
// A key may not be there, so its handle carries `undefined` too.
const maybe: Entry<Forecast | undefined> = forecasts.entry('london')
// @ts-expect-error a handle from a key is not one whose value is known to be there
const sure: Entry<Forecast> = forecasts.entry('london')
// @ts-expect-error a handle has no fields: a value is read through read()
maybe.temp
// @ts-expect-error the value type is checked on a write
forecasts.set('london', { temp: 'warm' })
const typed: Collection<Forecast> = forecasts

export { maybe, sure, typed, value }
