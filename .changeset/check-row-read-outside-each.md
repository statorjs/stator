---
"@statorjs/stator": patch
---

`stator check` reports a `read()` of a row that is not inside the row's own `each()`.

`read(row, …)` is live only where `row` is the parameter of the `each()` callback the read sits in. A row passed to a component and read there, or a read of any other plain value, passed the check and then failed the page with a 500 when it rendered. The check now reports each one at its line in the `.stator` file, and the error at render says what a row's read needs. A machine passed to a component as a prop is read as before.
