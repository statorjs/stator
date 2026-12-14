---
'@statorjs/stator': minor
---

An island's bundle carries no event schema and no validator unless the island's own code uses a schema. A machine an island runs with `use()` has its `events()` map taken out of the bundle, with any schema declared beside it that nothing else uses; a machine an island only dispatches to was already just a name. An island that wants to check a form with the same rules imports the schema by name, and reading `Machine.events` in an island script is an error at its line, in the bundler and in `stator check`. On the server, editing a schema resets that machine's sessions, as editing a guard does, and a validator's patch or minor release does not: a package a machine reaches only through its `events()` map counts toward its hash by major version (by minor below 1.0).
