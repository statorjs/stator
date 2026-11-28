---
'@statorjs/stator': minor
---

`stator:dispatch-refused` and `stator:dispatch-error` fire from the element that sent the event and bubble, so an ancestor can handle failures inside it. `window` listeners still receive both; `event.target` is now that element.
