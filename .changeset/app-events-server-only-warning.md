---
"@statorjs/stator": patch
---

`stator dev` lists the events of app machines that are not marked `serverOnly`.

A browser cannot send any event to an app machine today, so the mark changes nothing yet. 4.0 is planned to let a browser send any event that is not marked to a machine it may reach, and an event left unmarked would open. Declare each with `serverOnly<T>()`, or `serverOnly(schema)` to keep its schema. The list is printed when the dev server starts and again when an edit changes it, and is left out under `stator test`.
