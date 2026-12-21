import { defineApiRoute } from '@statorjs/stator/server'
import { contentError, discoverKind, outboundLinks, slugify } from '../../lib/content.ts'
import { createPost, postBySlug } from '../../lib/db.ts'
import { photoError, saveOriginal } from '../../lib/media.ts'
import { SYNDICATION_TARGETS, postUrl } from '../../lib/site.ts'
import OwnerMachine from '../../machines/owner.ts'

/**
 * Publishing: the post row is reference data (straight to SQLite), the
 * outbox work is machine work — one guarded PUBLISH_TARGET per outbound
 * link plus every configured syndication endpoint (Bridgy-style POSSE).
 * Authorization is the guard: an unauthenticated session's dispatches
 * simply don't commit, so the post is only created after the first target
 * commits — and for a post with no targets, a probe event checks auth.
 *
 * A post that cannot be published is answered with a refusal that names the
 * field at fault. The compose form shows it there and keeps what was typed,
 * the picked file included.
 */
const PHOTO_PROBLEMS = {
  'photo-type': { path: ['photo'], message: 'Photos must be JPEG, PNG, WebP, AVIF, or GIF.' },
  'photo-size': { path: ['photo'], message: 'Photos fit in 10MB.' },
  'photo-alt': { path: ['photo_alt'], message: 'A photo needs alt text. Describe what the picture shows.' },
} as const

export const POST = defineApiRoute({
  // A 10 MiB photo (MAX_PHOTO_BYTES) plus the form around it. Larger bodies
  // are refused with a 413 before the handler sees them.
  maxBodyBytes: 12 * 1024 * 1024,
  machines: [OwnerMachine],
  handler: async (request, { dispatch }) => {
    const form = await request.formData()
    const titleRaw = String(form.get('title') ?? '').trim()
    const content = String(form.get('content') ?? '')
    // Multipart delivers the photo as a File; the urlencoded no-photo form has
    // no entry at all. An empty file input still submits a zero-byte part.
    const photoEntry = form.get('photo')
    const photo = photoEntry instanceof File && photoEntry.size > 0 ? photoEntry : null
    const photoAlt = String(form.get('photo_alt') ?? '').trim()
    const contentProblem = contentError(content)
    if (contentProblem) {
      return { refusal: { code: 'content', issues: [{ path: ['content'], message: contentProblem }] } }
    }
    const photoProblem = photo ? photoError(photo, photoAlt) : null
    if (photoProblem) {
      const issue = PHOTO_PROBLEMS[photoProblem as keyof typeof PHOTO_PROBLEMS]
      return { refusal: { code: photoProblem, issues: [{ path: [...issue.path], message: issue.message }] } }
    }

    // Auth probe: a zero-target publish still must prove the session. The
    // RETRY_TARGET guard requires `authed` and a bogus key commits nothing
    // downstream (the outbox's own guard drops it). Runs BEFORE any disk
    // write — an unauthenticated request must not store bytes.
    const probe = await dispatch(OwnerMachine, { type: 'RETRY_TARGET', key: '@auth-probe' })
    if (!probe.committed) {
      return { refusal: { code: 'not-signed-in', message: 'Sign in first.' } }
    }

    const kind = discoverKind(titleRaw, content, photo !== null)
    let slug = slugify(titleRaw !== '' ? titleRaw : content.slice(0, 40))
    if (postBySlug(slug)) slug = `${slug}-${Date.now().toString(36)}`
    const saved = photo ? await saveOriginal(photo, slug) : null
    const post = createPost({
      slug,
      kind,
      title: titleRaw === '' ? null : titleRaw,
      content,
      photo_path: saved?.rel ?? null,
      photo_alt: photo ? photoAlt : null,
      photo_width: saved?.width ?? null,
      photo_height: saved?.height ?? null,
    })

    const targets = [...outboundLinks(content), ...SYNDICATION_TARGETS]
    for (const target of targets) {
      await dispatch(OwnerMachine, {
        type: 'PUBLISH_TARGET',
        postSlug: post.slug,
        sourceUrl: postUrl(post.slug),
        target,
      })
    }
    return { directives: [{ type: 'navigate', to: `/posts/${post.slug}` }] }
  },
})
