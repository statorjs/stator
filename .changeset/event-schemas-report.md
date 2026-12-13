---
'@statorjs/stator': minor
---

`stator dev` lists the machine events that have no schema when it starts: every event of a machine that still declares its events as a type only (`events: {} as Events`), by machine. 4.0 requires a schema for every event, and this is the list of what is left. `events.schemas` in the config sets what happens: `'warn'` (the default) prints the list, `'require'` prints it as an error and stops `createApp` and `stator start`, `'off'` says nothing. `stator build` and `stator check` are unchanged.
