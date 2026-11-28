---
'@statorjs/stator': minor
---

Routes declare `machines:` and `.stator` routes use `Stator.machines([...])`; `reads:` and `Stator.reads` are deprecated aliases until 4.0. `stator check` now warns, located, at every use of deprecated Stator API.
