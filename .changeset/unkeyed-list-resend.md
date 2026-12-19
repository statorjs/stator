---
'@statorjs/stator': patch
---

A list written with `each` and no `key`, whose rows read their item directly, is no longer sent again after every event on its machine. It was compared by reference, and every event leaves each row a new object, so an event that never touched the list resent the whole of it. The list is now compared by content and is sent only when a row differs.
