---
'@statorjs/stator': patch
---

A definition spread back into its definer with its machine list overridden (`{ ...Base, peers: [Other] }`, or `reads:`) takes the override. The deprecated `reads` alias on a definition is not enumerable.
