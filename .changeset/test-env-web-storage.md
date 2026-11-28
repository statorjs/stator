---
'@statorjs/stator': patch
---

A `// @env happy-dom` test gets happy-dom's `localStorage` and `sessionStorage` on Node 25 and later, where Node's own `localStorage` global is undefined by default.
