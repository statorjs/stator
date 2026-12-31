---
title: Reactivity and reads
description: "read() registers a binding, recompute diffs it, and the wire carries minimal patches."
sidebar:
  order: 3
---

Stator's reactivity has no proxies tracking field access, no signal graph and no dependency inference. You declare, on each node, exactly which state it shows. This page explains how that declaration becomes a minimal DOM update.

## Explicit reads, no auto-tracking

A node that shows reactive state says so with `read(machine, selector)`:

```astro
<p>Total: {read(cart, c => c.total)}</p>
```

The `read:` directive is the same read written on the element: `<p read:text={cart.total}></p>` binds the element's own text, and `read:href={row.url}` binds an attribute.

Nothing else is reactive. A bare `{cart.total}` would render once and never update, which is why `stator check` refuses it: a machine's value in markup goes through a `read`, or through `once` where rendering it once is what is meant. This is a deliberate trade. You type a little more, and in exchange the template shows everything that can update and the reason each thing does. The dependency is the selector you wrote and nothing else.

## read() registers a binding

`read()` does two things during the render pass. It runs the selector to get the current value for the initial HTML, and it **registers a binding** against the surrounding node. The binding captures the machine, the selector, the value and an allocated slot id. The machine instance is a proxy that reads through the live snapshot, so re-running the selector later always sees fresh state.

Bindings come in a few kinds depending on position: `text` (a slot in text content), `attr` (a whole attribute value), and the list and branch bindings produced by `each`/`when`/`match`. Each kind knows how to diff and how to patch itself.

## Every read has a source

A binding is filed under what it reads, and is run again when that changes. The source is a machine, a record of a [collection](/guides/collections/), a row of a [live list](/guides/keyed-lists/), another read, or several of these together. A row and a record are handed to a template as an **entry**, a handle whose fields are reached only through a read, so a read of one works anywhere the entry is passed: a component, a `when()` arm, a nested list.

The one place a read cannot sit is a `defer()` arm. A defer slot is filled once, so a live value there could never update, and the compiler says so.

## A plain conditional is chosen once

`{claims ? <Member /> : <Guest />}` and `{found && <Results />}` are ordinary expressions: they run when the page renders, and the markup they pick stays until the next full render. Nothing registers them, so nothing re-evaluates them. `when(read(machine, …), …)` is the live form: the test is a binding, the arm swaps by patch when the value changes, and bindings inside the arm are addressed under the arm's own id scope.

The difference matters for more than the branch itself. Slot ids are handed out in render order, so a plain conditional with bindings in it, or ahead of other bindings, decides the ids of everything after it. If the value behind it changes while a page is open (signing in or out in another tab, a machine value copied into a frontmatter `const`), the next render does not line up with the page. Stator detects that and [reloads the page](/guides/realtime-sse/) instead of patching it, so the page ends up right, at the cost of a reload. A branch on session or machine state that should follow that state belongs in `when(read(…))`.

## Slots and bindings

Every binding is filed two ways:

- By its **slot id**, the address of the spot in the DOM it controls.
- By its **source machine**, in an index (`byMachine`) from a machine name to the set of slots that read it.

The second index is what keeps recompute small. When an event touches `CartMachine`, the server does not re-check every binding on the page. It looks up the bindings that read the cart and recomputes only those.

## Recompute and diff

After a transition, the recompute pass walks the bindings for each touched machine, re-evaluates each selector, and compares the result against the value stored at render time:

- If the value is unchanged, nothing is emitted.
- If it changed, a [patch](/concepts/rendering-and-patches/) is produced targeting that binding's slot, and the stored value is updated.

Equality is pragmatic: `Object.is` first, then a shallow type check, then a `JSON.stringify` comparison for objects and arrays. Values that are structurally the same produce no patch, so the wire carries only real changes.

A binding produced by `when`/`match` reduces to a **key**: the branch re-renders only when the chosen branch changes, and not when the underlying value changes without changing the choice.

A plain conditional such as `{found ? <Poll /> : <Missing />}` or `{isOwner && <Tools />}` is not a binding, as described above. If its test comes from something that changes later (`Stator.request.claims()`, or a value read off a machine handle in the frontmatter), write `when(read(machine, …), …)` instead, so the branch is part of the page's live state and flips by patch. `stator check` and the editor warn about a plain conditional whose test traces back to claims or a machine handle and whose arms hold a binding or a component. A test computed by a helper function is not traced.

## read() on client machines

Inside a [client island](/guides/client-components/), the same spelling runs without a server. `{read(theme, (t) => t.label)}` subscribes to the island's local [actor](/concepts/state-machines/#definition-actor-instance) and writes the DOM when the selector's value changes. There is no recompute pass and no wire. The compiler lowers `read()` by the machine's location, so there is one primitive: declare on a node what state it shows. A server machine's node updates by patch, and a client machine's node updates by subscription. The mental model is the same on both sides of the [boundary](/concepts/server-client-boundary/).

## Four altitudes: the read family

Four constructs read machine state, each at a different altitude. They are distinct mechanisms:

| You write | Where | What it does |
| --- | --- | --- |
| `read(instance, selector)` | a template node | Renders the current value and registers a live binding at that DOM position. This is the subject of this page. |
| `Stator.machines([Defs])` | route frontmatter | Binds the route to machine definitions and hands back live instances. A machine with a key is named by a function of the request, `Stator.machines((request) => [Orders.at(request.params.org)])`. Also the route's declared dependency set: [SSE fan-out](/guides/realtime-sse/) watches exactly these machines. |
| `peers: [Defs]` | `defineMachine` | Declares that this machine may synchronously read those machines' state, and never send to them. It also [server-pins](/concepts/server-client-boundary/) the machine, since cross-machine reads can't resolve in a browser. |
| `helpers.peers` | actions, guards, selectors | The resolved, typed access a `peers:` declaration grants at runtime. It is how the cart prices an item against the catalog. |

When the docs say "a read" unqualified, they mean the first row, the template primitive.
