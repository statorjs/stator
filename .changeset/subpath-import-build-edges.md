---
'@statorjs/stator': patch
---

`stator build` keeps a `#` alias to a package's `.stator` export as written, so it works at `stator start`, and accepts a `#` import resolved through a nested `package.json`.
