---
"@statorjs/stator": patch
---

The in-memory session store kept the snapshots of a session that expired and was never read again, for the life of the process. An app running on one process with no Redis grew by every visitor who did not come back. The store now drops expired sessions on a sweep, which a write runs at most once a minute. Sessions in Redis were never affected, since Redis expires them itself.
