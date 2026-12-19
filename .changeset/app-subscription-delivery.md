---
'@statorjs/stator': patch
---

A subscription between two app machines now has the limits a subscription from a session machine already had. A cycle of emits between app machines ends with an error that names the last hops, where it used to overflow the stack. An app machine that refuses an event delivered by a subscription is no longer saved or fanned out, since it did not change.
