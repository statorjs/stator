---
'@statorjs/stator': patch
---

The page runtime at `/static/client.js` is minified in production and carries an `ETag` of its content. A browser still revalidates it on every page load, so a deploy is picked up at once, but the answer is now a bodyless `304` instead of the whole script. The dev server keeps the script readable, and the inspector script is served the same way.
