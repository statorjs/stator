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

Only the body is required. A presentational component is a body alone. A route adds frontmatter. An island (a client component) adds a `<script>`, and may keep frontmatter too. The regions are independent: frontmatter runs on the server, the `<script>` runs in the browser, and the split between them is the [server/client boundary](/concepts/server-client-boundary/). In a file that has both, the frontmatter and the `<script>` never see each other's bindings, in either direction.

## The frontmatter

The `---` region holds server-side setup: imports (a component imports machines type-only), and the `Stator.*` markers that the compiler rewrites:

- **`Stator.props<P>()`** is a component's typed props. `const { cart } = Stator.props<{ cart: InstanceOf<typeof CartMachine> }>()`.
- **`Stator.machines([...])`** is a route's live machine instances, in order. Routes only.
- **`Stator.request` / `Stator.response`** are a route's request context and response surface (status, headers, cookies, not found, redirects). Routes only. See [Routing](/guides/routing/).

The compiler enforces which markers are legal in which kind of file: `Stator.props` in a component, the route markers in a route, and it errors if you cross them.

The markers exist only in the frontmatter. Written in the template, even inside a prop expression like `<Form query={Stator.request.query} />`, they are a located compile error. Assign the value to a const in the frontmatter and use the const in the markup.

### Frontmatter reads and decides

A route's frontmatter runs more than once for one visit. It runs for the page, again when a live page connects, and again for every event the page sends, because each of those renders the page afresh to work out what changed. So frontmatter is for reading and deciding: read the request and the machines, work out what to show, and answer with a status or a redirect.

Anything the frontmatter does is done each time. A hit counter there counts a live page's visit several times, and a write to a database there is repeated on every click. A change to state is an event sent to a machine, from a handler or a [command route](/guides/api-routes/), where it happens once and its result reaches every page that shows it.

Frontmatter is plain TypeScript and not TSX, so JSX there is a located compile error. Conditional markup lives in the template (`when()`/`match()`), and a not-found page is `routes/404.stator`, not markup returned from the frontmatter.

An island file may carry frontmatter as well. It runs on the server, once per shell render, and its bindings are in scope for the template. No `Stator.*` markers are legal there. See [Client components](/guides/client-components/).

## The template body

The body is JSX-flavored markup that the compiler lowers to an `html\`…\`` server template. It supports text, `{read(...)}` bindings and their `read:` shorthand, `once:` for a value rendered once on purpose, the `when`/`each`/`match` control-flow callbacks, [directives](/guides/directives/), and component invocation (a capitalized tag like `<CartPage>`). Multiple top-level nodes are fine. See [Writing templates](/guides/templates/).

## `<style>` regions

A `<style>` block is component-scoped: the compiler hashes it and rewrites selectors so they only match this component's elements. Source order is preserved across multiple blocks. See [Scoped styles](/guides/scoped-styles/) for how scoping works and how to escape it.

## The `<script>` region

A `<script>` makes the file an [island](/guides/client-components/). Its imports are the component's **client dependency manifest**: a machine passed to `use()` here [runs in the browser](/concepts/server-client-boundary/#running-a-machine-or-addressing-one). The file's root must be a custom element whose tag matches the exported `StatorElement` subclass.

### is:inline and src opt-outs

An inline `<script>` means "this is a client component", so Stator needs a way to write a literal script tag. Two opt-outs emit the script verbatim instead:

- **`<script src="...">`** is an external reference, which is never a component.
- **`<script is:inline>`** is a verbatim inline script. Its body bypasses the compiler, so braces and `<` survive.

The discriminator keys off the presence of `src`/`is:inline`, and not whether the tag has any attribute. A `<script type="module">` or `<script lang="ts">` you meant as a component is not silently demoted to dead markup, and a bare inline `<script>` with no `StatorElement` is a compile error and not a silent drop. For typed structured data, prefer the [`<JsonLd>` component](/guides/templates/#structured-data-with-jsonld) over a hand-written `<script>`.
