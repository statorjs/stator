---
title: Directives
description: "Colon-namespaced directives: on:, error:, class:list, style:list, ref:, and is:inline."
sidebar:
  order: 2
---

Directives are colon-namespaced attributes (`name:arg`) the compiler lowers to runtime calls. Each one owns its whole attribute. Display is not a directive — `read()` is an expression, in text or attribute position, on server and client machines alike. Input capture is not a directive either: the control owns its draft, and a form sends it once, when it is submitted. See [Forms and inputs](/guides/forms-and-inputs/).

## on: — events

The handler must be a single `machine.send(...)`:

```astro
<button on:click={() => cart.send({ type: 'ADD_ITEM', productId: id })}>Add</button>
```

On a form, `on:submit` also takes `machine.submit('EVENT')`, with no arrow function. The form's controls become the event's fields when it is submitted:

```astro
<form on:submit={desk.submit('REGISTER')}>…</form>
```

A server template binds `on:click`, `on:dblclick`, `on:submit`, `on:change` and `on:input`. An event sent with `send` was fixed when the page rendered and carries nothing from the browser, so an event whose meaning is in its details (which key, where the pointer is) is not among them: binding any other is a render error. Handle those in a [client island](/guides/client-components/), where `on:` binds a method and takes any DOM event.

## error: — where a refusal is shown

`error:for="field"` marks the element that shows a refused field's message, and `error:form` the element for a message about the whole submission. Both go inside a `<form>`, render hidden, and are filled by the page runtime when the form is refused:

```astro
<input name="email" type="email" />
<p role="alert" error:for="email"></p>
<p role="alert" error:form></p>
```

They work in a form bound with `machine.submit` and in one posted with `data-stator-enhance`. See [a refusal is shown in the form](/guides/forms-and-inputs/#a-refusal-is-shown-in-the-form).

## class:list

Strings, conditional records, or `read()` entries compose into one class attribute:

```astro
<button class:list={{ 'btn': true, 'in-cart': read(cart, c => c.contains(id)) }}>
```

## style:list — reactive styles

Same model for inline styles:

```astro
<div style:list={{ color: read(theme, t => t.fg) }}>
```

## ref: — element handles

`ref:name` marks an element; it surfaces as `this.refs.name` in a [client component](/guides/client-components/). Takes no value:

```astro
<canvas ref:chart></canvas>
```

## Literal scripts: is:inline / src

An inline `<script>` is a [client component](/concepts/the-stator-file/#the-script-region). To emit a literal script instead, mark it:

```astro
<script is:inline>document.documentElement.dataset.theme = 'dark'</script>
<script src="/static/analytics.js"></script>
```

:::caution
A bare inline `<script>` with no exported `StatorElement` is a **compile error**, not a silently-dropped tag. Use `is:inline` or `src` for literal scripts.
:::
