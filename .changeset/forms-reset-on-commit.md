---
"@statorjs/stator": major
---

A form is reset when its event commits.

A form bound with `machine.submit(...)` was left as the visitor typed it after its event committed, so a form that adds something still held what had just been added. The page runtime now resets the form on a committed answer, with the browser's own reset: each control goes back to the value it was rendered with. A refused event still leaves the form as typed, to be corrected. A form posted to a command route with `data-stator-enhance` is reset the same way when the route takes it.

To keep what was typed after a commit, pass the new third argument: `machine.submit('SAVE', {}, { reset: false })`. An enhanced form says `data-stator-reset="false"`.

A form that edits a record and stays on the page should render the saved value in each control's `value`. The patch for it lands before the reset, so the form shows what a reload would.
