---
'@statorjs/stator': minor
---

`<form method="post" action="/contacts/save" enhance>` posts a form to a command route without a page load. It is the documented spelling of `data-stator-enhance`, and a form posted this way now behaves as a form bound with `machine.submit` does. A route that refuses the body, by its `body` schema or by answering 422 with a refusal, is shown in the form's `error:for` and `error:form` elements, and a field with no element reports through the browser's validation bubble. The form ignores a second submit while its POST is in flight. A form written `enhance` is reset to its rendered values once the route has answered. A form written `data-stator-enhance` keeps its values as before, gains the error display, and keeps working until 4.0. The request is still real `FormData`, so a file input works and the route's schema does its own coercion.
