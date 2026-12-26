---
"@statorjs/stator": patch
---

`stator check` warns when a `read()` selector reaches a machine or a collection the read was not given. Such a read runs again only when its own sources change, so the page keeps the other's old value. The check follows the selector into the functions of your app that it calls, in the same file or imported, and the warning names what was reached, the calls that reached it, and the form that takes both: `read([a, b], (a, b) => …)`. It does not follow a method called on an object or a function passed in as a value. Warnings never fail the check.
