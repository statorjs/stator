---
title: A content site
description: "A small publication on Stator: Markdown posts, an RSS feed, photos, a newsletter form and comments an editor approves, learning one concept at a time."
sidebar:
  order: 2.5
---

A client wants a small publication: posts written in Markdown, an RSS feed, photos, a newsletter signup and comments that an editor approves before they show. Most of the site is the same for every visitor. Stator is a reasonable choice for it, with one condition to weigh first: **Stator is not a static site generator. It is a Node process that has to stay running.** If the site has no form and no comments, [a static generator is the better tool](#when-not-to-reach-for-this).

Seven steps, and what each one costs to learn:

| Step | What you build | What you need to know |
| --- | --- | --- |
| 1 | Posts from Markdown files | pages and a plain module. No machine |
| 2 | Caching | nothing to write. One rule to keep |
| 3 | An RSS feed | a data route |
| 4 | Photos | one config line and `<Image>` |
| 5 | The newsletter form | a session machine, a command route, an effect |
| 6 | Moderated comments | a shared machine, a flow, a guard, claims |
| 7 | Storage | where each kind of data lives |

You can ship steps 1 to 4 without knowing what a machine is. The code blocks leave out some imports and styles, and say so where they leave out more.

## 1. Posts from Markdown files

A module in `lib/` reads every post when the app starts and keeps them in memory. It is ordinary TypeScript.

```ts
// lib/posts.ts
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { probeImage } from '@statorjs/stator/server'
import { marked } from 'marked'

const POSTS_DIR = resolve(process.env.CONTENT_DIR ?? 'content', 'posts')
const PHOTOS_DIR = resolve(process.env.CONTENT_DIR ?? 'content', 'photos')

async function loadPost(name: string): Promise<Post> {
  const { data, body } = parse(readFileSync(join(POSTS_DIR, name), 'utf8'))
  const post: Post = {
    slug: name.replace(/\.md$/, ''),
    title: data.title ?? 'Untitled',
    date: new Date(data.date ?? 0),
    summary: data.summary ?? '',
    html: await marked.parse(body),
  }
  // … the photo, in step 4
  return post
}

// Read once, when the app starts. Every request after that reads memory.
const files = readdirSync(POSTS_DIR).filter((name) => name.endsWith('.md'))
const posts = (await Promise.all(files.map(loadPost))).sort(
  (a, b) => b.date.getTime() - a.date.getTime(),
)
const bySlug = new Map(posts.map((post) => [post.slug, post]))

export function listPosts(): Post[] {
  return posts
}

export function postBySlug(slug: string): Post | undefined {
  return bySlug.get(slug)
}
```

The `Post` type and `parse`, which splits the frontmatter from the body, are left out. `marked` is one choice, and any renderer that returns an HTML string works.

The list page calls `listPosts()` in its frontmatter and maps over the result. The post page looks one up:

```astro
---
// routes/posts/[slug].stator
import { raw } from '@statorjs/stator/template'
import { postBySlug } from '../../lib/posts.ts'
import { formatDate } from '../../lib/site.ts'
import Layout from '../../templates/layout.stator'

const { params, query } = Stator.request

const post = postBySlug(String(params.slug))
if (!post) return Stator.response.notFound()
---
<Layout title={post.title}>
  <article>
    <h1>{post.title}</h1>
    <time datetime={post.date.toISOString()}>{formatDate(post.date)}</time>
    <div>{raw(post.html)}</div>
  </article>
</Layout>
```

Steps 4 and 6 add the photo and the comments, and step 6 reads `query` to thank a visitor who sent one.

- [`notFound()`](/guides/routing/#not-found-and-routes404stator) answers 404 and stops the route, so the markup below needs no check.
- **[`raw()`](/guides/templates/#trusted-html-with-raw) writes a string with no escaping.** The posts are files you committed, so their HTML is yours. Never pass it anything a visitor typed.
- Posts are read when the app starts, so publishing a post is a restart or a deploy.

## 2. What a page like this costs to serve

These pages read no session machine, so a visitor is given no session and no cookie, and a render reads memory. In production, a page or data route that Stator can show is the same for every visitor is sent with this header:

```
Cache-Control: public, max-age=0, s-maxage=60, stale-while-revalidate=300
```

`s-maxage` speaks to a shared cache, such as a CDN in front of the app. `max-age=0` tells a browser to ask again each time. **With nothing in front of the app, every request is still rendered by Node.** With a CDN in front, the app renders each page about once a minute for each cache, however many people read it. The lifetimes are `caching.sMaxAge` and `caching.staleWhileRevalidate` in the [config](/reference/config/#notes), and the dev server never sends the header.

The header is withdrawn when the page reads a session machine, the session's claims, a request header or a cookie. That is the one rule to keep. It is why the forms in steps 5 and 6 post to command routes: the pages around them stay the same for everyone.

## 3. An RSS feed

A [data route](/guides/api-routes/#data-get-routes) answers a `GET` with something other than a page.

```ts
// routes/feed.xml.ts
import { defineDataRoute } from '@statorjs/stator/server'
import { renderFeed } from '../lib/feed.ts'
import { listPosts } from '../lib/posts.ts'

// The file's name is the URL, and `.xml` makes a string answer application/xml.
export const GET = defineDataRoute({
  handler: () => renderFeed(listPosts()),
})
```

`renderFeed` is a template string that escapes each title and summary. The route gets the same `Cache-Control` as the pages, and an `ETag`, so a feed reader that polls is answered with a 304 and no body. Build its links from a configured origin and not from the request.

## 4. Photos

The [image endpoint](/guides/styling-and-assets/#images) resizes and converts photos on request. One config line mounts it, and a second tells the build to copy the content folder, which it cannot see from the code:

```ts
// stator.config.ts
import { defineConfig } from '@statorjs/stator/config'

export default defineConfig({
  // Photos sit beside the posts, and the image endpoint serves them at /photos/*.
  images: { dir: 'content/photos', path: '/photos' },
  // Posts are read with a path built at run time, so the build is told to copy them.
  build: { include: ['content'] },
})
```

`<Image>` always needs a width and a height, and a render never opens a file to find them. So `loadPost` measures each photo once, when the app starts:

```ts
// lib/posts.ts, inside loadPost
if (data.photo) {
  // An image's size is read once, here, so a render never opens the file.
  const { width, height } = await probeImage(readFileSync(join(PHOTOS_DIR, data.photo)))
  if (width && height) {
    post.photo = { src: `/photos/${data.photo}`, alt: data.photoAlt ?? '', width, height }
  }
}
```

```astro
{post.photo ? (
  <Image
    src={post.photo.src}
    width={post.photo.width}
    height={post.photo.height}
    alt={post.photo.alt}
    sizes="(max-width: 40rem) 100vw, 40rem"
    priority
  />
) : null}
```

A post names its photo in frontmatter (`photo: harbor.jpg`). [`<Image>`](/reference/components/#image--picture) comes from `@statorjs/stator/components` and writes the `srcset`.

### Photos in the Markdown body

A component cannot be used inside rendered Markdown, so an image written as `![alt](/photos/harbor.jpg)` is whatever tag your renderer emits. Most renderers let you replace that rule. The same two pieces do the work: `probeImage` measures the file as the post is read, and `getImage` is the function behind `<Image>` that builds the `src` and the `srcset`.

```ts
// lib/posts.ts
/** The size of each photo a post's body names, measured as the post is read. */
const sizes = new Map<string, { width: number; height: number }>()

const attr = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

marked.use({
  async: true,
  // Runs for every token before anything is rendered, and may wait.
  walkTokens: async (token) => {
    if (token.type !== 'image' || !token.href.startsWith('/photos/')) return
    if (sizes.has(token.href) || token.href.includes('..')) return
    const file = join(PHOTOS_DIR, token.href.slice('/photos/'.length))
    const { width, height } = await probeImage(readFileSync(file))
    if (width && height) sizes.set(token.href, { width, height })
  },
  renderer: {
    // What `<Image>` would emit, for a photo written as `![alt](/photos/x.jpg)`.
    image({ href, text }) {
      const size = sizes.get(href)
      // Not one of the site's photos: the renderer's own `<img>`.
      if (!size) return false
      const img = getImage({ src: href, ...size })
      const srcset = img.srcset ? ` srcset="${img.srcset}" sizes="100vw"` : ''
      return `<img src="${img.src}"${srcset} alt="${attr(text)}" width="${img.width}" height="${img.height}" loading="lazy" decoding="async">`
    },
  },
})
```

The size is measured in `walkTokens` because that step may wait and the renderer may not. A photo that is missing stops the app as it starts, which is when you want to hear about it. Two things differ from `<Image>`. Outside a render `getImage` uses the default widths, so a site that sets [`images.widths`](/reference/config/) passes the same list as `widths`. And the `loading`, `decoding` and `sizes` attributes are yours to write.

## 5. The newsletter form: the first machine

The form sits in the layout, on every page. It posts to a [command route](/guides/api-routes/), and `data-stator-enhance` has the page send it and show a refusal in place:

```astro
<form method="post" action="/newsletter" data-stator-enhance>
  <label>Get new posts by email <input name="email" type="email" required /></label>
  <p role="alert" error:for="email"></p>
  <p role="alert" error:form></p>
  <button type="submit">subscribe</button>
</form>
```

```ts
// routes/newsletter.ts
import { defineApiRoute } from '@statorjs/stator/server'
import * as v from 'valibot'
import { Email } from '../lib/schemas.ts'
import NewsletterMachine from '../machines/newsletter.ts'

export const POST = defineApiRoute({
  machines: [NewsletterMachine],
  body: v.object({ email: Email }),
  handler: async (request, { dispatch }) => {
    const { committed, refusal } = await dispatch(NewsletterMachine, {
      type: 'SUBSCRIBE',
      email: request.body.email,
    })
    if (!committed && refusal) return { refusal }
    return { directives: [{ type: 'navigate', to: '/newsletter' }] }
  },
})
```

`Email` is a Valibot schema that trims, lowercases and checks the address. A body that fails it is answered 422 before the handler runs, and the message lands in the `error:for="email"` element. See [forms and inputs](/guides/forms-and-inputs/#a-form-that-goes-somewhere-else).

The machine is a session machine: one per visitor, reached only by that visitor.

```ts
// machines/newsletter.ts
const NewsletterEvents = events({
  SUBSCRIBE: browserAllowed(v.object({ email: Email })),
  STORE_FAILED: serverOnly(),
})
type NewsletterEvent = typeof NewsletterEvents

export default defineMachine({
  name: 'NewsletterMachine',
  lifecycle: 'session',
  events: NewsletterEvents,
  context: { email: '', failed: false },
  initial: 'open',
  states: {
    open: {
      on: {
        SUBSCRIBE: {
          to: 'subscribed',
          do: (ctx, ev) => {
            ctx.email = ev.email
            ctx.failed = false
          },
          // The list is the database's. The machine remembers only what this
          // visitor's page shows.
          effect: async (_ctx, ev): Promise<NewsletterEvent | null> => {
            try {
              addSubscriber(ev.email)
              return null
            } catch {
              return { type: 'STORE_FAILED' }
            }
          },
        },
      },
    },
    subscribed: {
      on: {
        STORE_FAILED: {
          to: 'open',
          do: (ctx) => {
            ctx.failed = true
          },
        },
      },
    },
  },
  selectors: {
    email: (ctx) => ctx.email,
    failed: (ctx) => ctx.failed,
  },
})
```

- The [effect](/guides/effects/) writes after the response has gone. A call to a mailing-list provider goes there too.
- `STORE_FAILED` is `serverOnly`, so no browser can send it.
- `/newsletter` is the one page that reads this machine, with `Stator.machines([NewsletterMachine])` and a `match` on its state. It shows a visitor their own address, so it is not cached.

## 6. Moderated comments: a shared machine and a flow

A comment passes through three hands. The visitor's session machine decides whether to accept it. A [flow](/guides/flows/) carries it to a [shared machine](/guides/shared-machines/) that holds the queue. The editor approves it there.

The comment form posts to `routes/posts/[slug]/comments.ts`, which is the newsletter route again: it dispatches `COMMENT` with the slug from the URL and navigates back to the post. The session machine is the gate:

```ts
// machines/commenter.ts
export default defineMachine({
  name: 'CommenterMachine',
  lifecycle: 'session',
  events: events({
    COMMENT: browserAllowed(v.object({ slug: v.string(), ...CommentFields.entries })),
  }),
  refusals: {} as 'no-post' | 'slow-down',
  emits: {
    COMMENTED: {
      payload: (_ctx: CommenterContext, ev: NewComment) => ({
        id: randomUUID(),
        slug: ev.slug,
        name: ev.name,
        body: ev.body,
      }),
    },
  },
  context: { sent: 0 } as CommenterContext,
  initial: 'ready',
  states: {
    ready: {
      on: {
        COMMENT: {
          when: (ctx, ev, { refuse }) => {
            if (!postBySlug(ev.slug)) return refuse('no-post')
            if (ctx.sent >= MAX_PER_SESSION)
              return refuse('slow-down', { message: 'That is enough comments for today.' })
            return true
          },
          do: (ctx) => {
            ctx.sent += 1
          },
          emit: 'COMMENTED',
        },
      },
    },
  },
})
```

```ts
// flows/comments.ts
import { defineFlow, to } from '@statorjs/stator/server'
import CommenterMachine from '../machines/commenter.ts'
import CommentsMachine from '../machines/comments.ts'

/** A comment a visitor's own machine let through joins the queue the editor reads. */
export const queueComment = defineFlow({
  from: CommenterMachine,
  event: 'COMMENTED',
  send: (comment) => to(CommentsMachine, { type: 'RECEIVE', ...comment }),
})
```

The shared machine has one instance for the whole site:

```ts
// machines/comments.ts
/** What a signed-in editor's session carries. The sign-in route sets it. */
export type EditorClaims = { editor: true }

declare module '@statorjs/stator/machine' {
  interface Register {
    claims: EditorClaims
  }
}

const ById = v.object({ id: v.string() })

const CommentsEvents = events({
  // Sent by the flow in flows/comments.ts, after a visitor's own machine let it through.
  RECEIVE: serverOnly<{ id: string; slug: string; name: string; body: string }>(),
  // Sent from the editor's page. The guard below decides who that is.
  APPROVE: browserAllowed(ById),
  REJECT: browserAllowed(ById),
})
type CommentsEvent = typeof CommentsEvents

export default defineMachine({
  name: 'CommentsMachine',
  lifecycle: 'shared',
  // Approved comments are on every post, so anyone may read the machine.
  access: () => true,
  events: CommentsEvents,
  refusals: {} as 'forbidden',
  // The database is the record. The machine is filled from it when the app starts.
  load: () => ({ context: { comments: allComments() } }),
  context: { comments: [] as Comment[] },
  initial: 'open',
  states: {
    open: {
      on: {
        RECEIVE: {
          when: (ctx, ev) => !ctx.comments.some((c) => c.id === ev.id),
          do: (ctx, ev) => {
            ctx.comments.push({ ...ev, at: Date.now(), status: 'pending' })
          },
          effect: async (ctx, ev): Promise<CommentsEvent | null> => {
            const comment = ctx.comments.find((c) => c.id === ev.id)
            if (comment) insertComment(comment)
            return null
          },
        },
        APPROVE: {
          when: (_ctx, _ev, { sender, refuse }) => {
            const who = sender()
            return (!who.system && who.claims?.editor === true) || refuse('forbidden')
          },
          do: (ctx, ev) => {
            const comment = ctx.comments.find((c) => c.id === ev.id)
            if (comment) comment.status = 'approved'
          },
          effect: async (_ctx, ev): Promise<CommentsEvent | null> => {
            approveComment(ev.id)
            return null
          },
        },
        // REJECT has the same guard, removes the comment and deletes its row.
      },
    },
  },
  selectors: {
    approvedFor: (ctx) => (slug: string) =>
      ctx.comments.filter((c) => c.slug === slug && c.status === 'approved'),
    pending: (ctx) => ctx.comments.filter((c) => c.status === 'pending'),
  },
})
```

:::danger[Three decisions, and each has one home]
**Who may submit: anyone.** The guard on `COMMENT` checks that the post exists and caps a session at three. That slows a person and not a script, since clearing a cookie starts another session. Nothing a visitor sends is shown until an editor acts.

**Who may put a comment in the queue: only the flow.** `RECEIVE` is `serverOnly`, and a browser that posts it is answered 403. Mark it `browserAllowed` and anyone can skip the session machine's guard.

**Who may approve: the guard on `APPROVE`, and nothing else.** `access: () => true` lets every visitor reach this machine, and `browserAllowed` lets every one of them send `APPROVE`. The guard reads `sender()`, the server's own record of who sent the event, and refuses anyone whose claims do not say `editor`. Hiding the button is not a check. Delete the guard and any visitor can publish any comment by posting the event by hand.
:::

The post page names the machine and renders the approved comments for its slug:

```astro
const [comments] = Stator.machines([CommentsMachine])
```

```astro
<ul>
  {each(
    read(comments, (c) => c.approvedFor(post.slug)),
    (comment) => (
      <li>
        <strong>{read(comment, (c) => c.name)}</strong>
        <p>{read(comment, (c) => c.body)}</p>
      </li>
    ),
    { key: (comment) => comment.id },
  )}
</ul>
```

The name and body are a visitor's text, and the template escapes them. The page keeps its `Cache-Control`, because an `access` rule that takes no claims answers everyone alike.

The editor's sign-in is one route, which checks a password from the environment and writes the claim:

```ts
// routes/admin/login.ts
export const POST = defineApiRoute({
  body: v.object({ password: v.string() }),
  handler: async (request, { setClaims, rotateSession }) => {
    if (!verifyEditorPassword(request.body.password))
      return { refusal: { code: 'bad-password', message: 'Wrong password.' } }
    setClaims({ editor: true })
    rotateSession()
    return { directives: [{ type: 'navigate', to: '/admin' }] }
  },
})
```

`/admin` reads `Stator.request.claims()?.editor`. It shows the sign-in form to anyone else, and renders `pending` to the editor with two buttons: `comments.send({ type: 'APPROVE', id: comment.key })` and its `REJECT` twin. That check decides what the page draws, and the guard decides what happens. The [authentication recipe](/recipes/authentication/) has accounts, sign-out and more than one editor.

## 7. Where things are stored

| Data | Lives in | A deploy |
| --- | --- | --- |
| Posts and photos | files in the repository | replaces them. That is how you publish |
| Subscribers | a database table, written by an effect | leaves them alone |
| Comments | a database table, written by effects and read back by `load` | leaves them alone |
| "This visitor subscribed", the comment count | session machine state | may reset it, and nothing is lost |

**A machine's state is working state.** Its saved snapshot is discarded when the machine's code changes, so the subscribers and the comments are rows, and the machines hold a copy to render from. See [what survives a deploy](/guides/persistence/#what-survives-a-deploy).

This site uses `node:sqlite` and one file, which suits a small publication on a host with a persistent disk. A larger one uses a hosted database, and hands each address to its mail provider from the same effect.

## Hosting

- **A long-running Node process, and one of them.** The shared machine is in that process's memory, so two replicas would each hold their own queue. See [scaling](/guides/scaling/).
- **A disk that survives a deploy** for the database file, or a hosted database in its place.
- **A CDN in front, if traffic matters.** It turns the header in step 2 into fewer renders. [Production](/guides/production/) has the checklist.

## What to watch for

- **A cached page runs behind.** A shared cache holds a copy for 60 seconds, and may serve it for up to 300 more while it fetches a fresh one. An approved comment reaches visitors behind a CDN when that copy is replaced. Lower the two `caching` values or purge the post if that matters.
- **One read of the session undoes the caching.** A "signed in as" line in the layout, read from claims, withdraws the header from every page. Keep per-visitor things on their own pages, as `/newsletter` and `/admin` are.
- **The effect writes after the machine has changed.** If the database write throws, the framework logs it and the machine and the table disagree until a restart reloads from the table. For anything that matters more than a comment, catch the failure and answer with an event, as the newsletter machine does.
- **Every comment is held in the machine's context.** That suits hundreds. Past that, give the machine a key per post. See [where data lives](/recipes/where-data-lives/).
- **The queue is in a machine any page may read.** Only `/admin` renders it, and only for the editor. To keep a careless page from showing it later, hold pending comments in a second shared machine whose `access` reads the editor claim.
- **Three comments per session is not spam protection.** Rate limit at the proxy.

## When not to reach for this

Use a static site generator when the site is only pages: no form that writes, no comments, nothing an editor does in a browser. A folder of HTML on a CDN has no process to keep alive and costs less to host. The same holds when hosted services cover the interactive parts, such as an embedded signup form and a third-party comment widget.

Stator earns its process when the interactive parts are yours: the form, the queue and the approval sit in the same codebase as the posts, with the rules in guards you can test.
