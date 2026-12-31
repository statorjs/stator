---
"@statorjs/stator": major
---

A machine's `peers` may be a function of who it is, so it can read one instance of a machine with a key.

```ts
peers: (who) => [Plan.at(who.key)]
```

- **`who` is the machine's own key or session**: `who.key` on a machine with a key, and `who.claims<Staff>()` on a session machine. Nothing is written on the parameter, and the list it returns types every guard, action and selector.
- **A keyed peer may be absent**, so it is typed `T | undefined`: its key may name nothing, or the claims it is read from may not be there.
- **The instance read is held in memory while its reader is.**
- **Peers stay read-only.** A machine reads a peer's state and never sends to it. Sending between machines is a flow's.
- **Machines that read one another in a circle are refused** where they are defined, by name, with what to change. Two machines that each wait on the other's `load` are told so when the app starts.
