---
title: Styling and assets
description: "Global CSS, Tailwind, fonts, images, and WASM without a bundler plugin: why there is none, and what to do instead."
sidebar:
  order: 3.5
---

Stator has no bundler plugin surface. There is no `vite.config.ts` to fill in, no `plugins` key in `stator.config.ts`, and a bundler plugin you install does nothing. That is a decision, not a gap. This page says what to do instead.

## Why there is no plugin surface

Server templates never pass through a bundler. A `.stator` file compiles to a plain server module and runs as it is, in development and in production, with no module graph and no transform pipeline. The only code Stator bundles is the [client islands](/guides/client-components/), and islands are thin leaves by design.

A bundler plugin would reach islands and nothing else. Tailwind as a bundler plugin scans the island module graph and misses every class in a server template. An image plugin rewrites imports in island code and never sees the `<img>` in a route. Each works in a demo and splits your app into a tier where the plugin applies and a tier where it does not. That is the divergence between server and client, and between dev and prod, that Stator exists to remove.

So the needs that plugins usually meet are met outside the bundler, where they apply to the whole app.

## Global CSS

`static/` is served as it is under `/static/`. Link a stylesheet there from your layout like any other:

```astro
<link rel="stylesheet" href="/static/site.css">
```

`static/assets/` is the exception. The build writes its hashed files there (island bundles and the assets they import), and everything under `/static/assets/` is served to be cached for a year with no revalidation. Keep your own files out of it: a `logo.png` put there would not be fetched again after it changes.

Rules for one component live in that file's `<style>` block. See [Scoped styles](/guides/scoped-styles/). Use the two together: global CSS for the design system, and scoped blocks for the component.

## Tailwind

Tailwind is a file scanner that emits one stylesheet. It wants source globs, not a module graph, which is why it works with Rails, Django, and PHP, and why it works here. Point it at every directory that carries classes, server templates and islands alike, and link the output:

```bash
pnpm add -D tailwindcss @tailwindcss/cli
```

```css
/* styles/tailwind.css */
@import "tailwindcss";
@source "../routes";
@source "../templates";
```

```json
{
  "scripts": {
    "css": "tailwindcss -i styles/tailwind.css -o static/tailwind.css --watch",
    "dev": "stator dev",
    "build": "tailwindcss -i styles/tailwind.css -o static/tailwind.css --minify && stator build"
  }
}
```

```astro
<link rel="stylesheet" href="/static/tailwind.css">
```

Run `css` beside `stator dev`, in a second terminal or a `concurrently` script. The scan covers `routes/` and `templates/`, so a class used only in a server template is generated. A bundler plugin would miss it.

## Fonts

A webfont is files plus CSS, and no bundler is involved. Font tooling in other frameworks automates four things: self-hosting, `@font-face` generation, preload tags, and fallback metrics. Here each is a few lines you own.

Put the font files in `static/fonts/`. Variable-weight `woff2` is usually the only format you need, and a [Fontsource](https://fontsource.org) package is the standard place to get the files. A small copy script keeps the package as the source of truth. The `indie-blog` example's `scripts/sync-fonts.mjs` shows the pattern: resolve the package, copy the latin variable files, run it from `predev` and `prebuild`, and gitignore the output. Then declare the faces in your global stylesheet:

```css
@font-face {
  font-family: 'Inter Variable';
  src: url('/static/fonts/inter-variable.woff2') format('woff2');
  font-weight: 100 900;
  font-display: swap;
}

:root {
  --sans: 'Inter Variable', system-ui, sans-serif;
}
```

Preload the face your first paint uses, in the layout `<head>`. `crossorigin` is required on font preloads, even for same-origin files:

```html
<link rel="preload" href="/static/fonts/inter-variable.woff2" as="font" type="font/woff2" crossorigin>
```

`font-display: swap` renders text at once in the fallback and swaps when the font arrives. The swap shifts the layout unless the fallback has matching metrics. Add a second `@font-face` for a local system font, with `size-adjust`, `ascent-override` and `descent-override` matched to the webfont, so the swap changes glyphs and not geometry. The numbers come from font metrics. [`@capsizecss/metrics`](https://github.com/seek-oss/capsize) publishes them per family, and the [fontaine](https://github.com/unjs/fontaine) formula turns them into overrides: `size-adjust` is the ratio of average character widths, and each vertical metric is divided by it. This example, from `indie-blog`, is Literata falling back to Georgia:

```css
@font-face {
  font-family: 'Literata Fallback';
  src: local('Georgia');
  size-adjust: 107.67%;
  ascent-override: 109.31%;
  descent-override: 28.61%;
  line-gap-override: 0%;
}
```

Put it between the webfont and the raw system font: `font-family: 'Literata Variable', 'Literata Fallback', Georgia, serif`. Stator does not generate these numbers for you. That waits until a real app shows the need.

Like everything in `static/`, font files rarely change. Put long-lived cache headers on them at the CDN or proxy.

## Images

Images that are part of the design (logos, icons, decorative art) belong in `static/`, referenced by URL and cached by the framework's static headers.

Content images, such as uploads, photos and anything written at run time, go through the framework's image endpoint. Declare where they live and the endpoint mounts:

```ts
// stator.config.ts
export default defineConfig({
  images: { dir: 'media' },   // originals here; endpoint serves /media/*
})
```

The endpoint works like this:

- **The URL's extension is the delivery format.** Request `/media/2026/08/x.webp?w=800` and the stored `x.jpg` is converted and resized to match. The server never returns bytes that contradict an extension, and there is no negotiation by `Accept` header or user agent.
- **Widths come from an allowlist.** It is `images.widths`, and the default is `[400, 800, 1200, 1600]`. An open resize parameter would invite denial of service. A width that is not on the list is not an error: the endpoint redirects it to the next listed width up, and a width past the largest to the original. A caller always gets pixels at least as large as it asked for, and no variant exists outside the list.
- **Variants are cached on disk** beside the originals. Every response carries a content-hash ETag, and revalidation is a 304 with no body, so reseeding or copying media never invalidates caches. How long browsers cache is set in [config](/reference/config/) (`maxAge` / `staleWhileRevalidate` / `immutable`).
- **Transformation uses sharp**, behind a swappable `ImageTransformer` adapter. It is loaded only when `images` is configured.
- **GIF and SVG are served as originals only**, never resized or converted to or from another format. SVG responses carry security headers that neutralize scripts (`CSP: default-src 'none'` + `nosniff`), so uploaded vector art is safe to serve, and `<img>` and favicon uses still work.

To render, use [`<Image>`/`<Picture>`](/reference/components/#image--picture). They always emit `width` and `height`, which prevents layout shift. They build a `srcset` over the endpoint. They load lazily by default, with a `priority` mode for the one image above the fold. `<Picture>` adds art direction, a different crop per media condition: the endpoint cover-crops with `?w=&h=`, with widths from the allowlist and heights derived from the aspect allowlist.

Dimensions always come from you. Probe them **once at upload** with `probeImage()` and store them beside the file's path. Renders are synchronous and never do image IO, so intrinsic size is data you record at write time. Remote URLs render untouched, with no proxying and no transforms, and need dimensions like everything else.

Uploads stay app code. `request.formData()` delivers the `File`. You write it under `images.dir`, where dated subpaths keep directories manageable, and store the probed dimensions. The `indie-blog` example shows the whole thing.

## WASM

A `.wasm` file is an asset, not a transform. In an island, reference it relative to the module and instantiate it with the platform API:

```ts
const wasmUrl = new URL('./filter.wasm', import.meta.url)
const { instance } = await WebAssembly.instantiateStreaming(fetch(wasmUrl))
```

The island bundler emits the file beside the island's script with a hashed name and rewrites the URL, and it is served as `application/wasm`. There is no import syntax and no plugin. The same two lines work in any bundler and in none. A module hosted inside a Web Worker follows the same idiom with more wiring of your own. It is the one shape the framework's own tests do not exercise.

## What this is not

It is not a promise that every bundler feature has a Stator equivalent. Code splitting between islands, and transforms of island code itself, are the bundler's business and stay inside it. If something needs a transform on island code, open an issue with the use case. That evidence decides whether a mechanism gets built.
