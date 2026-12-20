---
'@statorjs/stator': patch
---

`stator build` keeps an app's own files under `static/assets/`. The build cleared that directory before writing island bundles into it, so an app with an island lost those files from `dist` and they answered 404 in production. They now sit beside the bundles. A file of the app's that holds the exact name of an emitted bundle with different contents fails the build with a message naming it.
