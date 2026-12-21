---
'@statorjs/stator': minor
'stator-vscode': patch
---

A form bound with `machine.submit` is checked against its event. The compiler reads the form's controls, whose names and types are static in the template, and the editor and `stator check` compare them with the event's schema. A field the event needs and no control supplies is an error on the `<form>` tag. A control the event has no field for, and a control whose type cannot produce the field's type (a text input for a `number`, a `<select>` with an option the event does not accept), is an error on the control's `name`. A field the page fixed with `submit`'s second argument needs no control. A component with a literal `name` prop counts as a control of unknown type. A form whose control names are expressions, or whose controls are rendered inside a callback such as `.map(...)`, cannot be checked, and the compiler warns at the control that it is not. A `type="file"` input inside a form bound with `machine.submit` is a compile error that names the fix, since a machine event is JSON.
