---
"@statorjs/stator": major
---

The names that still said "app" for a shared machine say "shared".

- **`app.dispatchToApp(Machine, event)` is `app.dispatch(Machine, event)`**, on the app object and in `boot`'s context. Code that still calls `dispatchToApp` throws and says what to write.
- **`persistence.app` is `persistence.shared`.** A config that still sets `persistence.app` throws.
- **`AppStore`, `InMemoryAppStore` and `RedisAppStore` are `SharedStore`, `InMemorySharedStore` and `RedisSharedStore`**, and the `appStore()` helper is `sharedStore()`.
- The standalone `dispatchToApp(store, machine, event)` export is `dispatchShared(store, machine, event)`.
- **A `SharedStore`'s methods are `load(name)` and `save(name, snapshot)`**, where they were `loadAppMachine` and `saveAppMachine`. A store you wrote yourself that still has the old names stops the app at start and says so.
- `RedisSharedStore` keeps its keys under `stator:shared` when no prefix is given, where it was `stator:app`.
- The storage line `stator start` prints says `shared` where it said `app`.
