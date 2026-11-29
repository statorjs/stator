---
'@statorjs/stator': patch
---

An unlisted-width image redirect encodes its `Location`, so a name with non-ASCII characters or a `%` no longer answers 500. A missing image is a 404 at any width, not a cacheable redirect.
