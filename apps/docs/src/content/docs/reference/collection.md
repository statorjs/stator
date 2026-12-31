---
title: "collection"
description: "Keyed collections: a named set of records that server code writes and pages and machines read."
sidebar:
  order: 3.5
---

`@statorjs/stator/collection` defines keyed collections. The module holds no server code, so a machine, a page and `boot.ts` can all import a collection. The [collections guide](/guides/collections/) covers when to use one.

## collection

```ts
function collection<V, Name extends string = string>(options: { name: Name }): Collection<V, Name>
```

Defines a collection held in the server's memory. A name belongs to one collection: a second call with a name already taken throws, except under `stator dev`, where it answers the first so records survive an edit. Give `Name` as a literal type (`collection<Robot, 'robots'>({ name: 'robots' })`) to name the collection in a machine's `peers`.

## Collection

```ts
interface Collection<V, Name extends string = string> {
  readonly name: Name
  get(key: string): V | undefined
  has(key: string): boolean
  keys(): string[]              // in the order first set
  readonly size: number
  readonly ready: boolean       // false until the first write or markReady()
  readonly stale: boolean       // true while the writer says records may be out of date
  set(key: string, value: V): void
  delete(key: string): boolean  // whether the key was there
  markReady(): void
  markStale(stale?: boolean): void
  entry(key: string): Entry<V | undefined>
  subscribe(listener: (change: CollectionChange) => void): () => void
}
```

Keys are strings. Writes in the same tick are announced together, once. `set` with the value a key already holds (by `Object.is`) is not a change and announces nothing.

`set`, `delete`, `markReady` and `markStale` throw while a machine is handling an event: a guard, an action and a selector only read. Write from an effect, from `boot.ts` or from a route.

## Entry

```ts
interface Entry<T> {
  readonly key: string
}
```

A handle on one key. It exposes the key and nothing else. The record is read with [`read(entry, selector)`](/reference/template/#read), which binds the read to that key. `collection.entry(key)` is an `Entry<V | undefined>`, since the key may not be there. A row of `each(collection, …)` is an `Entry<V>`.

## CollectionView and Member

```ts
interface CollectionView<V> {
  readonly ready: boolean
  readonly stale: boolean
  readonly members: readonly Member<V>[]  // every record, in the order first set
}

interface Member<V> {
  readonly key: string
  readonly value: V
}
```

What the selector of `read(collection, selector)` is given. A selector that returns members, filtered or reordered, gives `each` rows that are those records' entries.

## CollectionChange

```ts
interface CollectionChange {
  readonly changed: readonly string[]  // set since the last announcement and present now
  readonly removed: readonly string[]  // present at the last announcement and gone now
  readonly status: boolean             // ready or stale changed
}
```

What a `subscribe` listener is called with, once per batch. A key set and removed inside one batch, having not been there before, is in neither list. `CollectionListener` is the listener's type.

A machine does not subscribe to a collection. It reads one as a [peer](/reference/machine/#definemachine), and it is sent an event when one changes by a [flow](/reference/server/#a-collection-as-a-source) whose `from` is the collection and whose `event` is `'changed'`.
