---
'@statorjs/stator': patch
---

A plain property read of a machine inside a `when` or `match` arm or an `each` row is current when the arm is rendered again over the live connection. `value={checkout.name}` showed the value from when the page first connected, where `value={read(checkout, (c) => c.name)}` showed the current one. Both now read the same value. This covers selectors, `state` and `snapshot`.
