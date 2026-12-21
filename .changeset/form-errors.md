---
'@statorjs/stator': minor
---

A refused form shows the answer beside the field. `<p error:for="email"></p>` marks where a field's message goes and `<p error:form></p>` where a message about the whole submission goes. Both render hidden. When a form bound with `machine.submit` is refused, the page runtime puts each issue's message in the element for its field, marks the control `aria-invalid`, points its `aria-describedby` at the message and focuses the first invalid control. A field with an issue and no element for it reports through the browser's own validation bubble. The `error:form` element gets the refusal's `message`, or an issue the form has no field for. When there is nothing else to show it gets a default, which is the text the element was rendered with or "That could not be submitted." A schema failure and a guard's `refuse` are shown by the same rule, and everything is cleared on the next submit.
