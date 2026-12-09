---
'@statorjs/stator': patch
---

A value parsed from JSON can no longer pass for trusted template output (`html`, `raw()`, an `each`/`when`/`match` region, a `read()` result). The markers are now symbols, which JSON cannot carry.
