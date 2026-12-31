---
title: The .stator file
description: "The four regions of an SFC: frontmatter, template body, styles, and the client script."
sidebar:
  order: 5
---

A `.stator` file is Stator's single-file component. It has up to four regions, each with a clear job. The compiler splits them at the string level before any of them is parsed in detail.

## Four regions, one file

```astro
---
// 1. frontmatter — imports, props/machines, request/response
---
<!-- 2. template body — JSX-flavored markup -->

<style>/* 3. scoped styles */</style>

<script>/* 4. client component code */</script>
```

Only the body is required. A presentational component is a body alone. A route adds frontmatter. An interactive island adds a `<script>`, and may keep a frontmatter fence too. The regions are independent: frontmatter runs on the server, the `<script>` runs in the browser, and the split between them is the [server/client boundary](/concepts/server-client-boundary/). In a file that has both, the fence and the `<script>` never see each other's bindings, in either direction.

## The frontmatter fence

The `---` fences hold server-side setup: imports (a component imports machines type-only), and the `Stator.*` markers that the compiler rewrites:

- **`Stator.props<P>()`** is a component's typed props. `const { cart } = Stator.props<{ cart: InstanceOf<typeof CartMachine> }>()`.
- **`Stator.machines([...])`** is a route's live machine instances, in order. Routes only. For a machine with a key it takes a function of the request, `Stator.machines((request) => [Orders.at(request.params.org)])`, which runs before the rest of the fence. See [An instance per key](/guides/shared-machines/#an-instance-per-key).
- **`Stator.request` / `Stator.response`** are a route's request context and response surface (status, headers, cookies). Routes only. `Stator.request.canReach(machine)` asks whether this visitor may reach a machine before the page reads it. `Stator.response.notFound()` and `Stator.response.redirect(to, status)` end the route early, and both read well after `return`: `if (!Stator.request.canReach(customers)) return Stator.response.redirect('/login', 303)`.

The compiler enforces which markers are legal in which kind of file: `Stator.props` in a component, the route markers in a route, and it errors if you cross them.

The markers exist only in the fence. Written in the template, even inside a prop expression like `<Form query={Stator.request.query} />`, they are a located compile error. Assign the value to a const in the fence and use the const in the markup.

### The fence reads and decides

A route's fence runs more than once for one visit. It runs for the page, again when a live page connects, and again for every event the page sends, because each of those renders the page afresh to work out what changed. So the fence is for reading and deciding: read the request and the machines, work out what to show, and answer with a status or a redirect.

Anything the fence does is done each time. A hit counter in a fence counts a live page's visit several times, and a write to a database there is repeated on every click. A change to state is an event sent to a machine, from a handler or a [command route](/guides/api-routes/), where it happens once and its result reaches every page that shows it.

The function given to `Stator.machines` runs as often, and the compiler holds it to reading: it is an arrow that returns its array directly, and a key in it is made of the request and what is on it, a constant, and `??` for a fallback. Calling anything but the request there is a compile error.

The fence is plain TypeScript and not TSX, so JSX in the fence is a located compile error. Conditional markup lives in the template (`when()`/`match()`). A not-found page is `routes/404.stator`, which answers a 404 when the fence says `return Stator.response.notFound()`. It is not markup returned from the fence.

An **island** file may carry a fence as well. It runs on the server, once per shell render, which is the same contract a server component has, and its bindings are in scope for the template. No `Stator.*` markers are legal there: island props are declared by `static attrs`, and richer values arrive through the shell's use-site props. A fence in an island is for server work the island owns, such as imports, computed constants and queries. See [the server fence](/guides/client-components/#the-server-fence) in the client-components guide.

## The template body

The body is JSX-flavored markup that the compiler lowers to an `html\`…\`` server template. It supports text, `{read(...)}` bindings and their `read:` shorthand, `once:` for a value rendered once on purpose, the `when`/`each`/`match` control-flow callbacks, [directives](/guides/directives/), and component invocation (a capitalized tag like `<CartPage>`). Multiple top-level nodes are fine, because the compiler wraps them. See [Writing templates](/guides/templates/).

## `<style>` regions

A `<style>` block is component-scoped: the compiler hashes it and rewrites selectors so they only match this component's elements. Source order is preserved across multiple blocks. See [Scoped styles](/guides/scoped-styles/) for how scoping works and how to escape it.

## The `<script>` region

A `<script>` makes the file a [client component](/guides/client-components/). Its imports are the component's **client dependency manifest**: a machine imported here runs in the browser. The file's root must be a custom element whose tag matches the exported `StatorElement` subclass.

### is:inline and src opt-outs

An inline `<script>` means "this is a client component", so Stator needs a way to write a literal script tag. Two opt-outs emit the script verbatim instead:

- **`<script src="...">`** is an external reference, which is never a component.
- **`<script is:inline>`** is a verbatim inline script. Its body bypasses the compiler, so braces and `<` survive.

The discriminator keys off the presence of `src`/`is:inline`, and not whether the tag has any attribute. A `<script type="module">` or `<script lang="ts">` you meant as a component is not silently demoted to dead markup, and a bare inline `<script>` with no `StatorElement` is a compile error and not a silent drop. For typed structured data, prefer the [`<JsonLd>` component](/guides/templates/#structured-data-with-jsonld) over a hand-written `<script>`.
