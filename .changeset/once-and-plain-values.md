---
"@statorjs/stator": major
---

`stator check` refuses a machine's value that reaches markup outside a `read`. `{cart.total}`, a name the frontmatter set from a machine (`const p = catalog.bySlug(slug)`, then `{p.name}`), and a frontmatter function that reaches one are each rendered once, so the page keeps the value when the machine changes. Each is now an error that names the machine. A machine handed on whole, anything inside a `read`, and an event a handler describes are left alone.

`once` says a value is rendered once on purpose, such as the starting value of a field someone will type in. It has the two forms `read` has:

- `once:value={todo.title}` on an element or a component, for an attribute, a prop, `once:text` or `once:html`.
- `once(source, selector)` and `once(value)` anywhere a value goes: a condition, a list that is mapped, a field of an object.

`once` takes a machine, an entry, a collection or a read, and gives the plain value as it is when that part of the page renders. Nothing is bound, so a later change sends no patch. Inside an arm it is taken again each time the arm is rendered.

A `read` in a route's frontmatter gives the page one read to build on: `const product = read(catalog, (c) => c.bySlug(slug))`, then `read:text={product.name}`.
