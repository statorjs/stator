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
// 1. frontmatter — imports, props/reads, request/response
---
<!-- 2. template body — JSX-flavored markup -->

<style>/* 3. scoped styles */</style>

<script>/* 4. client component code */</script>
```

Only the body is required. A pure presentational component is just a body; a route adds frontmatter; an interactive island adds a `<script>` — and may keep a frontmatter fence too. The regions are independent — frontmatter runs on the server, the `<script>` runs in the browser, and the split between them *is* the [server/client boundary](/concepts/server-client-boundary/). Three regions, two worlds: in a file that has both, the fence and the `<script>` never see each other's bindings, in either direction.

## The frontmatter fence

The `---` fences hold server-side setup: imports (machines are imported **type-only** in components), and the `Stator.*` markers that the compiler rewrites:

- **`Stator.props<P>()`** — a component's typed props. `const { cart } = Stator.props<{ cart: InstanceOf<typeof CartMachine> }>()`.
- **`Stator.machines([...])`** — a route's live machine instances, in order. Routes only. 3.1+; before 3.1 it is `Stator.reads([...])`, which keeps working through 3.x as a deprecated alias and is removed in 4.0. A fence uses one or the other, not both.
- **`Stator.request` / `Stator.response`** — a route's request context and response surface (status, headers, cookies). Routes only.

The compiler enforces which markers are legal in which kind of file: `Stator.props` in a component, the route markers in a route, and it errors if you cross them.

The markers exist only in the fence. Written in the template, even inside a prop expression like `<Form query={Stator.request.query} />`, they're a located compile error: assign the value to a const in the fence and use the const in the markup.

The fence is plain TypeScript, not TSX — no JSX inside it. Conditional markup lives in the template (`when()`/`match()`), and a not-found page cascades to `routes/404.stator` rather than being returned from the fence; JSX in the fence is a located compile error.

An **island** file may carry a fence as well. It runs on the server, per shell render — exactly a server component's contract — and its bindings are in scope for the template. No `Stator.*` markers are legal there: island props are declared by `static attrs`, and richer values arrive through the shell's use-site props. What a fence is for is server work the island owns — imports, computed constants, queries — see [the server fence](/guides/client-components/#the-server-fence) in the client-components guide.

## The template body

The body is JSX-flavored markup that the compiler lowers to an `html\`…\`` server template. It supports text, `{read(...)}` bindings, the `when`/`each`/`match` control-flow callbacks, [directives](/guides/directives/), and component invocation (a capitalized tag like `<CartPage>`). Multiple top-level nodes are fine — the compiler wraps them. See [Writing templates](/guides/templates/).

## `<style>` regions

A `<style>` block is component-scoped: the compiler hashes it and rewrites selectors so they only match this component's elements. Source order is preserved across multiple blocks. See [Scoped styles](/guides/scoped-styles/) for how scoping works and how to escape it.

## The `<script>` region

A `<script>` makes the file a [client component](/guides/client-components/). Its imports are the component's **client dependency manifest** — a machine imported here runs in the browser. The file's root must be a custom element whose tag matches the exported `StatorElement` subclass.

### is:inline and src opt-outs

Because an inline `<script>` *means* "this is a client component," Stator needs a way to write a literal script tag. Two opt-outs emit the script verbatim instead:

- **`<script src="...">`** — an external reference is never a component.
- **`<script is:inline>`** — a verbatim inline script (its body bypasses the compiler, so braces and `<` survive).

The discriminator keys off the **presence** of `src`/`is:inline`, not "has any attribute." That's intentional: an incidental `<script type="module">` or `<script lang="ts">` you meant as a component won't be silently demoted to dead markup — and a bare inline `<script>` with no `StatorElement` is a compile error, not a silent drop. For typed structured data, prefer the [`<JsonLd>` component](/guides/templates/#structured-data-with-jsonld) over a hand-written `<script>`.
