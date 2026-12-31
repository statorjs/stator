---
title: What is Stator?
description: "Stator in one paragraph: a server-canonical framework built around isomorphic state machines."
sidebar:
  order: 1
---

This page makes the case in framework terms — components, reactivity, rendering models. If that vocabulary isn't home turf, [the simple version](/introduction/the-simple-version/) tells the same story without it.

Stator is a **server-canonical** web framework. Your application's state lives in **state machines** on the server, your templates **read** from those machines, and **events** are the only thing that changes state. When state changes, the server computes the minimal set of DOM updates and sends them back as small patches — so the page changes exactly where its underlying state changed, and nowhere else.

Machines hold the state your app decides. Two other homes sit beside them: a [keyed collection](/guides/collections/) holds records the app is told about and cannot refuse, such as a forecast or a device's status, and durable facts live in your own database. [Where data lives](/recipes/where-data-lives/) draws the lines.

## Stator in one paragraph

Most frameworks put state inside the component tree and reconcile a virtual DOM to keep the screen in sync. Stator inverts that. A machine is the single source of truth for a slice of state; a template declares, on each node, which piece of machine state that node displays; and an event handler sends a typed event to a machine. There is no client-side re-render loop to reason about — the server already knows which reads depend on which machine, so it patches only the affected nodes.

## "DOM renders where its state lives"

This is the one axiom everything else follows from. A node that shows `read(cart, c => c.total)` is bound to the cart's total; when the cart changes, that node — and only that node — updates. "Server-canonical" isn't a separate design choice you opt into, it's the consequence: if state is canonical in a machine and the DOM renders where that state lives, then the machine, and therefore the rendering authority, lives on the server.

Interactivity that genuinely belongs in the browser (a theme toggle, an open/closed menu) opts *out* into a [client island](#opt-in-client-islands) — a small custom element whose machine runs in the browser. The boundary between the two is decided by one thing: where you import the machine.

## What you get

- **`.stator` single-file components** — frontmatter for imports and props, a JSX-flavored body, scoped `<style>`, and an optional client `<script>`.
- **Typed state machines** — `defineMachine` with a typed event union, transitions, guards, selectors, and cross-machine composition: a machine reads others through `peers`, and a [flow](/guides/flows/) says what one machine's fact sends to another.
- **Session and shared machines** — a session machine is one visitor's own. A shared machine is one for everybody, or one per key, and is closed to browsers until its `access` rule says who may reach it.
- **Machine-mediated dispatch** — you address a machine by its imported definition and send a typed event; no magic strings.
- **Keyed collections** — `collection()` is a named, in-memory set of records that server code writes and pages and machines read with the same `read` and `each`. See [Keyed collections](/guides/collections/).
- **Slot-level server rendering** — `read(machine, selector)` registers a binding; changes come back as targeted DOM patches over a small wire format, never a full re-render.

### Opt-in client islands

When a piece of state should never touch the server, a `.stator` file can *be* a custom element: its `<script>` exports a `StatorElement` subclass and its machine runs in the browser. You reach for an island deliberately, not by default. See [Client components](/guides/client-components/).

## How it differs

- **vs. React / RSC** — no file coloring. A machine is neither "server" nor "client" by declaration; where it runs is decided per use site by import location, and the compiler checks portability.
- **vs. Astro** — Astro ships islands of components; Stator's unit is the machine, and the server stays authoritative for state, not just the initial HTML.
- **vs. Svelte / Solid** — the same goal of fine-grained updates, but reactivity is a machine read you *declare on a node*, computed server-side, not a compiler-tracked signal in the browser.
- **vs. HTMX** — the same "HTML over the wire" instinct, but you send typed events to typed machines and get back structured patches, not opaque fragments.
- **vs. Phoenix LiveView / Livewire** — the closest architecture: the server holds the state, diffs it, and patches the DOM over a live connection. Stator brings that model to TypeScript/JSX, with state machines as the state primitive and the machine — not the page — as the unit of composition.

## What Stator is not (today)

:::caution[Scope]
Stator targets a **single-replica** deployment today. It is not an offline or local-first framework, not a home for canvas-heavy client-state apps, and not a static site generator. Durable delivery to another session's machines (the inbox), horizontal scaling across replicas, and nested/parallel statecharts are explicitly deferred. See [Why Stator](/introduction/why-stator/#when-not-to-yet) for the full list of limits.
:::

## Where to go next

- [Why Stator](/introduction/why-stator/) — the problems it solves and the tradeoffs you accept.
- [The mental model](/introduction/mental-model/) — the whole model in one read.
- [Quick start](/introduction/quick-start/) — a running app in a few minutes.
