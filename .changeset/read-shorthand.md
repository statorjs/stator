---
"@statorjs/stator": minor
---

A `read:` directive writes a read of one source in place. `<td read:text={row.sku}></td>` is the element's content, `<a read:href={row.url}>` is an attribute, and `<div read:html={renderContent(post.content)}></div>` is the content as trusted markup. On a component it sets a prop: `<Plate read:colorway={line.colorway} />`.

The source is the one name in the expression that a field is read from, so `read:text={formatPrice(cart.total)}` reads `cart`. A prop or a callback's parameter used whole is a source too, as in `read:style={plateStyle(colorway)}`. A constant, a function or a namespace import declared in the frontmatter is never one, so `labels[row.status]` reads `row`. Two candidates are a compile error that names both, and a read of several sources stays `read([a, b], …)`.

`read:text` puts the value on the element itself, with no `<span>` around it. `stator check` and the editor see the `read()` call a directive stands for, and report a wrong field at the directive.

Compiled output imports two more names from the runtime, so the compiled-shape contract is now 2. A library compiled before this is refused until it is compiled again.
