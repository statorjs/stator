---
title: "components"
description: "Built-in server components: Image and Picture for CLS-safe responsive images, JsonLd for typed structured data."
sidebar:
  order: 7
---

`@statorjs/stator/components` holds the framework's built-in server components.

## JsonLd

```ts
function JsonLd(props: JsonLdProps): HtmlFragment

interface JsonLdProps {
  json: Thing | Thing[]      // schema-dts types; an array renders as an @graph
  space?: string | number    // pretty-print indent
}
```

Renders a typed schema.org JSON-LD `<script type="application/ld+json">` block:

```astro
import { JsonLd } from '@statorjs/stator/components'
<JsonLd json={{ "@type": "Product", name: "Pocket Notebook" }} />
```

The payload is typed against `schema-dts`. It gets `@context` added, or is wrapped as an `@graph` for an array. It is serialized with `<`, `>` and `&` written as JSON `\u003c`-style escapes, the form JSON-LD specifies for `<script>` content. A value containing `</script>` can't break out of the element, and consumers still parse the original text. Use this instead of hand-writing the block through `raw()`. A literal `<script>` in a template would trip both text auto-escaping and the rule that an inline script is a client component.

## Lower-level exports

- `ldToString(json, space?)` is the serializer `JsonLd` uses. It returns one entity (with `@context`) or an `@graph`, escaped so it is safe to embed verbatim in a `<script>` element.

## Image / Picture

```ts
function Image(props: ImageProps): HtmlFragment
function Picture(props: PictureProps): HtmlFragment
function getImage(opts: GetImageOptions): ResolvedImage
function getPicture(props: PictureProps): ResolvedPicture

type ImageProps = {
  src: string          // image-endpoint path (/media/…) or a remote URL
  width: number        // dimensions are REQUIRED, always — renders never probe;
  height: number       // store intrinsic size at upload via probeImage()
  alt: string          // required; decorative images say alt=""
  sizes?: string       // default '100vw' when a srcset applies
  crop?: number        // cover-crop ratio (w/h); 1 = square, 16 / 9 = widescreen
  format?: 'jpg' | 'png' | 'webp' | 'avif'
  widths?: number[]    // srcset candidates; mirror images.widths if changed
  decoding?: 'sync' | 'async' | 'auto'   // default 'async'
  class?: string
} & (
  // The shorthand OR the attributes it stands for — never both.
  | { priority?: boolean; loading?: never; fetchpriority?: never }
  | { priority?: never; loading?: 'eager' | 'lazy'; fetchpriority?: 'high' | 'low' | 'auto' }
)

type PictureProps = ImageProps & {
  formats?: ImageFormat[]        // <source> chain, default ['avif', 'webp']
  sources?: PictureSource[]      // art direction — different geometry per media condition
}

interface PictureSource {
  media: string          // e.g. '(max-width: 30rem)'
  crop: number           // width / height of the crop; 1 = square, 16 / 9 = widescreen
  sizes?: string
  widths?: number[]
}

interface ResolvedPicture {
  sources: ResolvedPictureSource[]   // <source> candidates <Picture> would render
  image: ResolvedImage               // the fallback <img>'s own resolved data
}
```

`<Image>` emits one `<img>`:

- `width`/`height` are always present, so the browser reserves the aspect-ratio box before any bytes load.
- Endpoint-served sources get a `srcset` over the [image endpoint](/guides/styling-and-assets/#images).
- `loading="lazy"` and `decoding="async"` are the defaults.
- It carries its own scoped baseline styles (`display: block`, `max-width: 100%`, `height: auto`), so it needs no app CSS. Layer your own radius, margin or `object-fit` on top with `class`.

`<Picture>` wraps it in modern-format `<source>` elements with the stored format as the fallback. It collapses to a plain `<img>` when no source applies: a remote URL, or an image smaller than every candidate width.

`getImage()`/`getPicture()` are the pure resolvers beneath `<Image>`/`<Picture>`. They return no markup, only the computed `src`/`srcset`/dimensions (and, for `getPicture()`, the resolved `<source>` list). Use them when you need a `<picture>` shape the built-in component doesn't offer: pass the same props and place the result in your own markup. `SOURCE_TYPES` (`Record<ImageFormat, string>`, e.g. `avif` → `'image/avif'`) is exported alongside them for building your own `<source type>` attributes.

**Cropping.** `crop` is a ratio the endpoint cover-crops to (`?w=&h=`). The reported `width`/`height` describe the cropped result, so the reserved box matches what arrives. The ratio must be on the endpoint's allowlist (`images.aspectRatios`: square, 4:3, 3:2, 16:9 and their portrait duals by default). A ratio the endpoint would reject is a render error, never a silently dropped source.

Use `sources` when the geometry varies by breakpoint (art direction). Each entry crops under its media condition, crossed with every format including the stored one. Without the stored-format row, a browser with no modern-format support would fall past the media condition to the uncropped fallback. A per-source `crop` overrides the component-level one for that breakpoint. A single fixed geometry, such as a thumbnail grid, needs only `crop` on the component and no media query.

Inside a configured app, srcset widths and crop validation read the resolved config from the render state, so component output can't drift from what the endpoint accepts.

**Loading control.** Pass `priority` for the one above-the-fold image. It means `loading="eager"` and `fetchpriority="high"`, because a lazy-loaded hero image is an LCP regression. A grid wants its whole first row eager with only the first image at high priority, so `loading`, `fetchpriority` and `decoding` are also settable directly with their native names and values. The shorthand and the attributes it stands for are mutually exclusive in the types: `<Image priority loading="lazy">` fails to typecheck.

Remote URLs (`http…`) render untouched: no srcset, no proxying, no transforms. They require dimensions like everything else, which keeps every `<Image>` CLS-safe. GIFs and SVGs render as originals only.
