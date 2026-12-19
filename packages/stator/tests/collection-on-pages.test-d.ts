// Type-level tests for a page reading a collection. Checked by `tsc --noEmit`.
import { collection, type Entry } from '../src/collection/index.ts'
import { each } from '../src/template/each.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'

type Place = { name: string; temp: number }
const places = collection<Place>({ name: 'places-types' })

// A key may not be there, so the selector is given `undefined` too.
read(places.entry('london'), (p) => p?.temp)
// @ts-expect-error the value may be undefined
read(places.entry('london'), (p) => p.temp)

each(places, (place) => {
  // A row's entry is there: no `undefined` to handle.
  const row: Entry<Place> = place
  // @ts-expect-error a row is a handle, not the record
  place.name
  return html`<li>${read(row, (p) => p.name)}</li>`
})

// @ts-expect-error a collection has its own keys: `key` is for a list from a read
each(places, () => html``, { key: () => 'x' })
