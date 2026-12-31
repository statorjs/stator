---
"@statorjs/stator": patch
---

A session that ends with a live page open is announced as `disconnected` from that page.

`Sessions` announced `ended` for it and nothing for the page, and `ended` does not say which page, so a list of who is on a page kept the visitor on it for good. `disconnected` is now announced first, with the reason `offline`, and then `ended`.

Also: an app closed and started again in the same process no longer inherits the first one's record of who is on which page, `stator dev`'s app stops its timers when it is closed, and `createDevApp`'s config type takes `realtime`.
