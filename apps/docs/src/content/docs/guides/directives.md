---
title: Directives
description: "Colon-namespaced directives: on:, read:, once:, error:, class:list, style:list, ref:, and is:inline."
sidebar:
  order: 2
---

Directives are colon-namespaced attributes (`name:arg`) that the compiler turns into runtime calls. Each one owns its whole attribute. Input capture is not a directive: the control owns its draft, and a form sends it once, when it is submitted. See [Forms and inputs](/guides/forms-and-inputs/).

## on: events

The handler must be a single `machine.send(...)`:

```astro
<button on:click={() => cart.send({ type: 'ADD_ITEM', productId: id })}>Add</button>
```

On a form, `on:submit` also takes `machine.submit('EVENT')`, with no arrow function. The form's controls become the event's fields when it is submitted:

```astro
<form on:submit={desk.submit('REGISTER')}>…</form>
```

A server template binds `on:click`, `on:dblclick`, `on:submit`, `on:change` and `on:input`. An event sent with `send` was fixed when the page rendered and carries nothing from the browser. That rules out DOM events whose meaning is in their details, such as which key was pressed or where the pointer is. Binding any event outside those five is a render error. Handle those in a [client island](/guides/client-components/), where `on:` binds a method and takes any DOM event.

## read: a live value in place

`read:<name>={expr}` is a read of one source, written on the element it fills. It is short for `<name>={read(source, (source) => expr)}`:

```astro
<td read:text={line.name}></td>
<a read:href={`/p/${line.slug}`} read:text={line.name}></a>
<Plate read:silhouette={line.silhouette} />
```

`read:text` and `read:html` set the element's own content, any other name is an attribute, and on a component it is a prop. A read of several sources stays the call, `read([a, b], (a, b) => …)`. See [the read: shorthand](/guides/templates/#the-read-shorthand) for how the source is found.

## once: a value taken once

`once:<name>={expr}` takes the value as it is when that part of the page renders and binds nothing. It is for a value that should not follow the machine, such as the starting value of a field someone will type in:

```astro
<input name="title" once:value={todo.title} />
```

It takes the names `read:` takes. See [a value rendered once](/guides/templates/#a-value-rendered-once).

## error: where a refusal is shown

`error:for="field"` marks the element that shows a refused field's message, and `error:form` the element for a message about the whole submission. Both go inside a `<form>`, render hidden, and are filled by the page runtime when the form is refused:

```astro
<input name="email" type="email" />
<p role="alert" error:for="email"></p>
<p role="alert" error:form></p>
```

They work in a form bound with `machine.submit` and in one posted with `data-stator-enhance`. See [a refusal is shown in the form](/guides/forms-and-inputs/#a-refusal-is-shown-in-the-form).

## class:list

`class:list` composes strings, conditional records and `read()` entries into one class attribute:

```astro
<button class:list={{ 'btn': true, 'in-cart': read(cart, c => c.contains(id)) }}>
```

## style:list for reactive styles

`style:list` does the same for inline styles:

```astro
<div style:list={{ color: read(theme, t => t.fg) }}>
```

## ref: element handles

`ref:name` marks an element, which a [client component](/guides/client-components/) reaches as `this.refs.name`. It takes no value:

```astro
<canvas ref:chart></canvas>
```

## Literal scripts: is:inline / src

An inline `<script>` is a [client component](/concepts/the-stator-file/#the-script-region). To emit a literal script, mark it:

```astro
<script is:inline>document.documentElement.dataset.theme = 'dark'</script>
<script src="/static/analytics.js"></script>
```

:::caution
A bare inline `<script>` with no exported `StatorElement` is a **compile error**. It is never dropped silently. Use `is:inline` or `src` for literal scripts.
:::
