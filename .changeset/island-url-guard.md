---
"@statorjs/stator": patch
---

An island no longer writes a `javascript:` URL to the page.

A template rendered on the server empties a `javascript:` or `vbscript:` value in `href`, `src` and the other attributes a browser fetches or navigates to. An island's own attribute writes did not: `<a href={read(profile, (p) => p.url)}>` inside an island set whatever its machine held, when it connected and on every change. An app that passes a URL a visitor chose into such an island could be made to render a link that runs script when clicked.

The guard is now in the one function every tier uses to set an attribute, so an island's writes are held to what a server render is. An island compiled into a library picks it up from the app's Stator with no rebuild. The island's shell applies it too, to a url-bearing attribute on the island's own element at first render, which a later patch of the same attribute already did.

If an island of yours binds a URL attribute to a value a visitor can set, update.
