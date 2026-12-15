---
'@statorjs/stator': patch
---

A package that emits declarations can export a machine declared with `events()`. The machine's type carries a symbol key that `@statorjs/stator/machine` did not export, so `tsc` failed with "cannot be named" and a library could not publish such a machine. The entry now exports the key as the type `CHECKED`, with `SameAsOutput`; the machine's file imports it: `import { type CHECKED, defineMachine, events } from '@statorjs/stator/machine'`.
