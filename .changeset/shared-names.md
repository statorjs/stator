---
"@statorjs/stator": major
---

The names that still said "app" for a shared machine say "shared".

- **`app.dispatchToApp(Machine, event)` is `app.dispatch(Machine, event)`**, on the app object and in `boot`'s context. Code that still calls `dispatchToApp` throws and says what to write.
- **`persistence.app` is `persistence.shared`.** A config that still sets `persistence.app` throws.
- **`AppStore`, `InMemoryAppStore` and `RedisAppStore` are `SharedStore`, `InMemorySharedStore` and `RedisSharedStore`**, and the `appStore()` helper is `sharedStore()`.
- The standalone `dispatchToApp(store, machine, event)` export is `dispatchShared(store, machine, event)`.
- The storage line `stator start` prints says `shared` where it said `app`.
