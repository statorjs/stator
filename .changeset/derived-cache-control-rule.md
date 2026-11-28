---
'@statorjs/stator': patch
---

A derived `Cache-Control` no longer replaces one set by middleware or a handler, and is never added to a redirect or to a request carrying `Authorization`.
