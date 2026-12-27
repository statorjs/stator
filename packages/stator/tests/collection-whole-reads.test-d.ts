// Type-level tests for reading a collection as a whole. Checked by `tsc --noEmit`.
import { collection, type Entry } from '../src/collection/index.ts'
import { each } from '../src/template/each.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'

type Place = { name: string; temp: number }
const places = collection<Place>({ name: 'places-whole-types' })

read(places, (c) => {
  const ready: boolean = c.ready
  const stale: boolean = c.stale
  const name: string | undefined = c.members[0]?.value.name
  const key: string | undefined = c.members[0]?.key
  return { ready, stale, name, key }
})

// A list of members gives rows that are entries, with no key to pass.
each(
  read(places, (c) => c.members.filter((m) => m.value.temp > 10)),
  (place) => {
    const row: Entry<Place> = place
    // @ts-expect-error a row is a handle, not the member the selector saw
    place.value
    return html`<li>${read(row, (p) => p.name)}</li>`
  },
)

// A list of the app's own objects is an ordinary list, with its own key.
each(
  read(places, (c) => c.members.map((m) => ({ id: m.key, label: m.value.name }))),
  (row) => html`<li>${read(row, (r) => r.label)}</li>`,
  { key: (row) => row.id },
)
