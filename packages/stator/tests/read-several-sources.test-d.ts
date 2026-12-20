// Type-level tests for a read of several sources. Checked by `tsc --noEmit`.
import { collection } from '../src/collection/index.ts'
import { defineMachine } from '../src/server/define-machine.ts'
import { each } from '../src/template/each.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'
import type { InstanceOf } from '../src/template/types.ts'

type Place = { name: string; temp: number }
const places = collection<Place>({ name: 'places-several-types' })

const Settings = defineMachine({
  name: 'SettingsSeveralTypes',
  lifecycle: 'session',
  context: { units: 'c' as 'c' | 'f' },
  initial: 'idle',
  states: { idle: {} },
  selectors: { units: (c) => c.units },
})
declare const settings: InstanceOf<typeof Settings>

// One argument per source: a record that may be absent, a machine instance,
// and a collection's view.
const joined = read([places.entry('a'), settings, places], (place, s, all) => {
  const p: Place | undefined = place
  const units: 'c' | 'f' = s.units
  const ready: boolean = all.ready
  // @ts-expect-error the record may not be there
  place.name
  return `${p?.name}${units}${ready}`
})
const text: string = joined.value
void text

// @ts-expect-error the selector takes no more arguments than there are sources
read([places.entry('a'), settings], (_p, _s, extra: number) => extra)

// A filtered list of members still gives entry rows.
each(
  read([places, settings], (c, s) =>
    c.members.filter((m) => (s.units === 'c') === m.value.temp > 0),
  ),
  (place) => html`<li>${read(place, (p) => p.name)}</li>`,
)
