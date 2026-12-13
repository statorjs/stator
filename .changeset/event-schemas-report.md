---
'@statorjs/stator': minor
---

`stator dev` lists the machine events that no `events()` map declares when it starts: every event of a machine that still declares its events as a type only (`events: {} as Events`), by machine. 4.0 requires a schema for every event, and this is the list of what is left. `events.schemas` in the config sets what happens: `'warn'` (the default) prints the list, `'require'` prints it as an error, stops `createApp` and `stator start`, and makes `stator check` and `stator build` fail for a machine that declares its events as a type only, so the gap is found in CI; `'off'` says nothing. Under `'warn'` and `'off'`, `stator build` and `stator check` are unchanged.
