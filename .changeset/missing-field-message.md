---
"@statorjs/stator": patch
---

A field a form did not send is refused with the message the app wrote for it. An empty number input and a radio group with nothing picked send nothing, and Valibot answers a key that is absent with a message of its own, so the form showed `Invalid key: Expected "seats" but received undefined` under the field. When a schema's issue names a field that was not sent, the value is now checked once more with that field present and `undefined`, and those are the messages reported. This holds for an event's payload and for a command route's `body`. It changes which message is shown and nothing about what is refused.
