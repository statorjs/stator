---
'@statorjs/stator': minor
---

A command route can pass a refusal back to the form that posted to it. A handler that returns `{ refusal }`, usually the one `dispatch` handed it when a machine's guard refused, is answered 422 in the shape `/__events` refuses with, so a form posted with `data-stator-enhance` shows it in its `error:for` and `error:form` elements. The request log records it as a refusal, at debug.
