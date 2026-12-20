---
'@statorjs/stator': minor
---

`read` takes several sources. `read([forecasts.entry(id), settings], (forecast, s) => …)` gives the selector one argument per source and runs again when any of them changes. Machines, collection entries and whole collections are taken together, so a record is joined with a visitor's machine at the binding and the read still listens to that record's key alone. A list filtered by a machine is the same form: `each(read([places, settings], (c, s) => c.members.filter(…)), (place) => …)`, with rows that read their own records.

`class:list` and `style:list` now register one binding for all the sources in their spec. Two fixes come with it: a spec that read two machines could miss a patch when the second change brought the attribute back to its first value, and a collection entry read inside a spec was handed the collection in place of the record.
