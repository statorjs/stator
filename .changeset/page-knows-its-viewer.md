---
"@statorjs/stator": minor
---

A page is given its viewer's session reference as `Stator.request.session`, the same reference a shared machine's guard reads as `sender().session`. A page hands it to a selector to ask what a machine holds about the person looking, as in `read(room, (r) => r.seatOf(me))`, so a session machine is no longer needed only to copy a shared machine's facts about one visitor back to their page. The reference is not the session's id and proves nothing. A page that reads it is given a session and is never cached. A hand-written page route says it reads it with `session: true`. The `rooms`, `live-poll` and `guestbook` examples no longer have a session machine.
