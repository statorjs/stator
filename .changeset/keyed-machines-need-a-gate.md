---
"@statorjs/stator": major
---

A machine with a key needs something that says which keys a visitor may reach.

A browser names the key, so a machine that lets a visitor in for every key lets them bring an instance into being for any key they make up. `defineMachine` refused this only when the `access` rule took no parameters. It now also refuses a rule that takes the claims and not the key, such as `access: (claims) => claims !== undefined`, unless the machine has a `load`.

To fix a machine this stops, do one of two things. Give it a `load` that answers `undefined` for a key that names nothing. Or have the rule take the key and check it: `access: (claims, key) => claims?.org === key`.
