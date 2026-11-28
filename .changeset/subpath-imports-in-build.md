---
'@statorjs/stator': patch
---

`stator build` resolves `#` subpath imports as `stator dev` does. A route importing a component through one lost its scoped CSS and island script in the build.
