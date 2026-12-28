---
"@statorjs/stator": major
---

Two things that broke on a later change are refused when they are written.

A row of a live list needs an element of its own. A row whose root is a `when()`, `match()` or `each()` had no element when that region rendered nothing, and rows are found by position, so every later insert, remove and move landed one row off. It now throws at render and names the fix: put the region inside the row's element, `<li>{when(…)}</li>`, or leave the row out of the list in its selector.

A `defer()` cannot sit in a part of the page that is rendered again: an arm of a `when()` or `match()` that a read drives, or a row of `each()`. A defer is filled once, as the page is first sent, so when the arm or row was rendered again it came back empty. It is a compile error where the compiler can see it, and throws at render where it is reached through a component. Move the defer outside, or load the data in a machine and show it with `read()`.
