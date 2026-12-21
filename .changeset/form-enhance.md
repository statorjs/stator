---
'@statorjs/stator': minor
---

A form posted to a command route with `data-stator-enhance` behaves as a form bound with `machine.submit` does. A route that refuses the body, by its `body` schema or by answering 422 with a refusal, is shown in the form's `error:for` and `error:form` elements, and a field with no element reports through the browser's validation bubble. The form ignores a second submit while its POST is in flight. The form is left as the visitor typed it: what happens next is the route's to say, in the envelope it returns. The request is still real `FormData`, so a file input works and the route's schema does its own coercion.
