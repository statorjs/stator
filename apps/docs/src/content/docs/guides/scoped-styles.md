---
title: Scoped styles
description: "Component-scoped <style> via the data-s-<hash> attribute, and :global escapes."
sidebar:
  order: 3
---

A `<style>` block in a `.stator` file is scoped to that component. Its rules do not reach other components, and theirs do not reach it.

## How scoping works

The compiler hashes the component and appends a `data-s-<hash>` attribute to every element it renders, then rewrites each selector's subject to require that attribute:

```css
/* you write */        .card { padding: 1rem }
/* compiles to */      .card[data-s-a1b2c3] { padding: 1rem }
```

Only the subject (the rightmost compound) is scoped, so descendant and combinator selectors keep working:

```css
.card .title { … }   →   .card .title[data-s-a1b2c3] { … }
```

## Escape with :global(...)

Wrap a selector, or part of one, in `:global(...)` to opt out of scoping. Use it to style markup the component does not render itself:

```css
:global(.prose a) { text-decoration: underline }
```

## Keyframes

`@keyframes` names are scoped by the component's hash, and `animation` and `animation-name` references are rewritten to match. Two components can both define `@keyframes spin` without a collision.

## With class:list

Scoped rules match classes composed at runtime by [`class:list`](/guides/directives/#classlist), because the scope attribute is on the element, not the class. A class that a read turns on gets its scoped rule the same way a static one does.

## The `stator-inspector` layer (dev only)

The only cascade layer Stator declares is `stator-inspector`, where the dev inspector puts its own styles. It is the lowest-priority layer on purpose. Your app's styles are unlayered, and unlayered author styles beat every `@layer`, so the inspector can never override the page it inspects. You meet it only if your app also uses `@layer` and you are working out the order. Declare your layers however you like. The layer is never present in production.

## Beyond the component

Scoped blocks are for the component. A design system, a reset, or Tailwind belong in a global stylesheet served from `static/`, and no bundler plugin is involved. See [Styling and assets](/guides/styling-and-assets/).

A scoped block can also be published: a package ships compiled components with their sibling CSS, and a consuming route picks up only what it reaches. See [Component libraries](/guides/component-libraries/).
