---
'@statorjs/stator': minor
---

The button that submits a form sends its `name` and `value`, as it does in a form the browser submits. This holds for a form bound with `machine.submit`, where it becomes a field of the event, and for a form posted with `data-stator-enhance`. Two buttons that share a name (`<button name="intent" value="draft">` and `<button name="intent" value="publish">`) are checked against the event as one field whose type is the union of their values.
