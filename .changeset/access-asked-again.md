---
"@statorjs/stator": patch
---

A page whose fence redirects is not given a live connection or sent its events.

When a session's claims change, its live connections close and each page connects again. A page that reads a machine the session may no longer reach was already told to load again. A page that asks `canReach` first and redirects was connected as before. It is now told to load again too, and an event sent from it is not taken, so the redirect its fence writes is what the visitor gets.
