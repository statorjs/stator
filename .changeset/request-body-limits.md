---
'@statorjs/stator': minor
---

Request bodies can be capped: `requests.maxBodyBytes` in config and `maxBodyBytes` per API route, with a 413 over the limit. No default in 3.x, where a body over 1 MiB logs a warning; 4.0 defaults to 1 MiB.
