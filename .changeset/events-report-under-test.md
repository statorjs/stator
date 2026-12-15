---
'@statorjs/stator': patch
---

`stator test` no longer prints the list of undeclared machine events. Every test file starts an app of its own, so an app with machines still declared as a type got the same list once per file, over the test results. `stator dev` prints it as before, and so does a test run when the config sets `events.schemas` to `'warn'`; `'require'` is still an error everywhere.
