---
title: Rendering and patches
description: "The render pass, binding registration, and the target/op patch model."
sidebar:
  order: 6
---

This page traces what happens between a machine changing and the DOM updating: the render pass that registers bindings, and the wire format that carries the changes.

## The single render pass

Rendering a route runs once, synchronously, against an active render state. As the template executes, each `read()`, `each`, `when`, and reactive directive **registers a binding** on that render state and produces HTML. When the pass finishes, the server holds two things: the HTML to send, and a map of every binding on the page keyed by slot id and indexed by source machine.

This pass is the only time the template runs. After it, the page is its registered bindings. Nothing re-executes the template to update the DOM. Updates come from [recompute](/concepts/reactivity-and-reads/#recompute-and-diff) and patching.

## Slot and element id allocation

Bindings address the DOM two ways:

- **Slot ids** mark a position in content (the text a `read()` controls). List and branch bodies push a scope prefix, so a slot inside the third cart line has an id scoped to that line. Ids stay stable and unambiguous as lists grow.
- **Element ids** mark a specific element (the target of an attribute patch).

The allocation is deterministic within a render, so the same binding gets the same address on every pass.

## The target/op wire format

A patch is two orthogonal parts: a **target** (where) and an **op** (what to do there).

```ts
type Patch =
  | { target: { kind: 'slot';    id: string }; op: 'text'; value: string }
  | { target: { kind: 'slot';    id: string }; op: 'html'; value: string }
  | { target: { kind: 'element'; id: string }; op: 'attr'; name: string; value: string }
```

Targets and ops are independent dimensions, which keeps the format small and extensible: a new capability is a new op or a new target, and not a new message type.

`insert` / `remove` / `move` on slot targets are the [live list](/guides/keyed-lists/) ops: emitted from a server-side diff, applied sequentially against the list's element children by index.

:::note[Reserved]
`attr-add` / `attr-remove` and `prop` on element targets are reserved in the format but not yet emitted.
:::

## Scope subsumption

When a list or branch body is replaced wholesale with an `html` patch, the new HTML already contains the fresh values of every binding inside it. Any finer-grained `text`/`attr` patches whose slots live inside that scope are redundant, and applying them afterward would either do nothing or hit the wrong element. The recompute pass detects this and **drops the subsumed descendant patches**, sending only the one `html` patch. Without that, the page could flicker from stale to fresh.

## Native DOM apply

On the client, a small applier dispatches each patch on `target.kind` then `op` and performs the matching native DOM operation: set text, swap inner HTML, set or remove an attribute. No framework runtime reconciles a tree. It is direct DOM mutation. An unknown op is logged and skipped instead of throwing, so a page whose runtime is older than the server skips an op it does not know and keeps working.

## Transport-agnostic

The same patch shape travels over both transports. A POST event response and an [SSE](/guides/realtime-sse/) push carry identical patch lists, and the recompute pass does not know which one delivers its output. That is why making a route live changes nothing about how it renders. Only the channel differs.

## When patches are valid: the divergence contract

A patch is a diff against **server truth**, and applying it assumes your DOM matches that truth. Live pages (`// @stator live`) get this guaranteed: an initial sync converges the page on connect, fan-out keeps it converged, and the dispatching tab's own connection is skipped (its POST response already carried the diff). Non-live pages hold the guarantee only under two conditions:

- **One tab per session per page.** A second tab's dispatches update the server, and the first tab's next dispatch works from that truth, but the first tab's DOM does not hear about them until navigation.
- **No shared-machine reads.** Another visitor's changes to shared state reach a non-live page the same way, which is not until navigation.

Outside that contract the framework fails safe and says so. Slot ids are scoped by branch arm and by list key, so a patch computed for content your page is not showing can never write into the wrong element. It is skipped with a console warning. If a page reads shared state or expects multi-tab coherence, declare it `live`.

Client code has one obligation: **never remove server-owned DOM.** Islands hide and show it (CSS classes, `hidden`), and the slots must stay in the document to receive patches. An island that deletes server-rendered nodes orphans them until the next navigation.
