---
"@statorjs/stator": minor
---

A form bound with `machine.submit(...)` is checked with the controls its components render. A template's type says which controls it always renders outside a form of its own, so a form that renders `<CustomerFields />` is checked against the event with those fields: a field the event needs and nobody renders is an error on the form, and a component control the event has no field for, or of the wrong type, is an error on the component.
