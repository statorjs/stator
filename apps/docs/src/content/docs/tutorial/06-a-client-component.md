---
title: 6. A client component
description: "Add a theme toggle that runs only in the browser, written as a whole-file custom element."
sidebar:
  order: 6
---

Some state does not belong on the server. A light and dark theme toggle should change at once, persist in the browser, and never cost a round trip. In this step you build it as a **client component**: a whole `.stator` file that compiles to a custom element running in the browser.

## When state shouldn't touch the server

Adding to a cart is server state: it is authoritative, persisted, and shared with checkout. The theme is the opposite: local, instant, and per device. Sending it through the server would put the network into every click for no benefit. As a rule of thumb, **if losing the state on a server restart would be fine and a round trip would feel slow, it belongs on the client.**

## The whole-file element

Create `templates/theme-toggle.stator`. Unlike a server component, its root is a custom element (a lowercase, hyphenated tag) and it carries a `<script>`:

```astro title="templates/theme-toggle.stator"
<theme-toggle>
  <button class="theme-toggle-btn" type="button" on:click={toggle} aria-label="Toggle theme">
    <span>{read(theme, (t) => t.label, '☀ Light')}</span>
  </button>
</theme-toggle>

<script>
  const Theme = machine(
    { mode: 'light' },
    {
      on: { TOGGLE: (s) => { s.mode = s.mode === 'light' ? 'dark' : 'light' } },
      select: { label: (s) => (s.mode === 'dark' ? '☾ Dark' : '☀ Light') },
    },
  )

  export class ThemeToggle extends StatorElement {
    theme = use(Theme, () => ({ mode: readStoredTheme() }))

    toggle() {
      this.theme.send('TOGGLE')
      const mode = this.theme.mode
      document.documentElement.dataset.theme = mode
      try { localStorage.setItem('stator-theme', mode) } catch {}
    }
  }

  function readStoredTheme() {
    try { return localStorage.getItem('stator-theme') === 'dark' ? 'dark' : 'light' } catch { return 'light' }
  }
</script>

<style>
  .theme-toggle-btn {
    font: inherit;
    cursor: pointer;
    padding: 0.35rem 0.7rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
    color: var(--text);
  }
</style>
```

The `<script>` is what makes this a client component. Its contents run in the browser. A machine imported or defined here is a client machine, for the one reason that it lives in the `<script>` and not in the frontmatter. The exported class name (`ThemeToggle`) must match the root tag (`<theme-toggle>`).

A client component can carry a scoped `<style>` as a server one does. It is the same four-region `.stator` file, scoped the same way.

## machine(context, behavior)

`machine(context, behavior)` is the short way to define a small client machine inside a `<script>`. The context, which is plain data, comes first. The behavior comes second: an `on` map of events, and `select` for derived values. They are separate arguments so TypeScript can infer the context and type every handler and selector against it. Here `Theme` holds a `mode`, toggles it, and derives a `label`. It is the same machine model as the server's `defineMachine`, sized for a component. Event names are typed from the `on` keys, so a typo in a `send` is a compile error. A machine that needs typed payloads can declare a full union with `events: {} as MyEvents`, as the [client components guide](/guides/client-components/) shows.

## extends StatorElement + use()

`StatorElement` is the base class for a client component. It starts the component's machines when the element connects and stops them when it disconnects, and it provides `this.attrs` and `this.refs`. You declare a machine instance as a class field with `use()`:

```js
theme = use(Theme, () => ({ mode: readStoredTheme() }))
```

`this.theme` is a live instance: `this.theme.send('TOGGLE')` dispatches, and `this.theme.label` reads a selector. It is the same surface as a server machine, running in the browser.

### the seed

The second argument to `use()` is the **seed**, the machine's initial context. Here it is a thunk (`() => ({ ... })`) and not a plain object, because it reads from `localStorage`. Neither that nor `this.attrs` is available when the class field is first constructed. A thunk seed waits until the element connects to the DOM, when the attributes and the browser environment are ready. **Use a thunk whenever the seed depends on `this.attrs` or the browser.**

## read() and on: in a component

Inside a client component, the directives mirror the server:

- `on:click={toggle}` calls the component's `toggle()` method on click.
- `{read(theme, (t) => t.label, '☀ Light')}` keeps the text of the `<span>` in sync with the `label` selector. It is the same `read()` you used on server machines, reading a client machine. When `mode` changes, `label` recomputes and the span updates, and the server is not involved. The third argument is what the server renders before the island connects, so the button is not empty on first paint.

Put `<ThemeToggle />` in the layout header you built in [step 4](/tutorial/04-layouts/), so it appears on every page. Update `templates/customer-layout.stator`:

```astro title="templates/customer-layout.stator"
---
import type { InstanceOf } from '@statorjs/stator/template'
import type CartMachine from '../machines/cart.ts'
import BaseLayout from './base-layout.stator'
import ThemeToggle from './theme-toggle.stator'

const { cart } = Stator.props<{ cart: InstanceOf<typeof CartMachine> }>()
---
<BaseLayout>
  <div child="header" class="brand-bar">
    <a href="/" class="brand">Desksmith</a>
    <a href="/cart">Cart ({read(cart, c => c.itemCount)})</a>
    <ThemeToggle />
  </div>
  <children />
</BaseLayout>

<style>
  .brand-bar {
    display: flex;
    align-items: center;
    gap: 1rem;
    max-width: 60rem;
    margin: 0 auto;
    padding: 1rem;
    border-bottom: 1px solid var(--border);
  }
  .brand { font-weight: 600; margin-right: auto; }
</style>
```

This is the complete file. The only changes from step 4 are the `ThemeToggle` import and `<ThemeToggle />` in the header, and the `<style>` block stays. The toggle switches the theme at once, from any page, with no round trip to the server. The catalog and the header use the theme tokens from `app.css`, so the whole app changes palette.

## Avoiding a flash on load

One rough edge is left. On a reload, the page paints in light mode for a frame before the component connects and applies the stored dark theme. Fix it by applying the stored theme before the first paint. Add a small inline script to the `<head>` of `templates/base-layout.stator`:

```astro title="templates/base-layout.stator" side="none"
<script is:inline>
  if (localStorage.getItem('stator-theme') === 'dark') {
    document.documentElement.dataset.theme = 'dark'
  }
</script>
```

`is:inline` tells Stator to emit this `<script>` as written and not treat it as a client component. Use it for any literal inline script. It runs synchronously before the body renders, so there is no flash.

## What you built · next

You have a custom element with its own machine in the browser, its own persistence, and a live binding, and it never makes a round trip to the server. In [step 7](/tutorial/07-persisting-state/) you go back to the server and make the cart survive restarts.
