---
"@statorjs/stator": patch
---

Sessions a flow ended and that are still being found are saved with the sessions.

They were saved with the shared machines, which are held in memory unless the app configures a shared store. An app that kept its sessions in Redis and its shared machines in memory lost the list on a restart, and a session that had not been found yet could be used again. The list is now kept in the session store, so it is as durable as the sessions it names.

The `Store` contract no longer says every session has the same life. Sessions are answered in the order they fall due whatever life each was given, which both shipped stores already did.
