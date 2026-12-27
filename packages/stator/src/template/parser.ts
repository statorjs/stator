import { allocElementId, type ElementId, type RenderState } from '../server/render-context.ts'
import { isUrlAttribute, safeAttrUrl } from '../wire/safe-url.ts'

type Mode =
  | 'text'
  | 'after_lt'
  | 'tag_name'
  | 'in_tag'
  | 'attr_name'
  | 'attr_after_eq'
  | 'attr_value_dq'
  | 'attr_value_sq'
  | 'closing_tag'

export type ValuePosition =
  | { kind: 'text' }
  | {
      kind: 'attr-value'
      attrName: string
      elementId: ElementId
      /** True if the static template literal had any non-whitespace content
       *  in this attribute value before the interpolation. Used to enforce
       *  the one-source-per-attribute rule. */
      hasLiteralText: boolean
    }
  | { kind: 'directive'; elementId: ElementId }
  | { kind: 'invalid'; reason: string }

/**
 * Streaming HTML builder. Consume static template strings via pushStatic, then
 * call positionForValue between strings to learn where an interpolation will land.
 * For directive / attr-value positions, the parser will assign a data-stator-id
 * to the parent element on demand via ensureCurrentElementId / addAttribute.
 */
export class HtmlBuilder {
  private chunks: string[] = []
  private mode: Mode = 'text'

  // Position in chunks where additional attributes for the current open tag
  // should be spliced in. Null when not inside a tag-open.
  private tagOpenInsertIdx: number | null = null
  private currentElementId: ElementId | null = null

  // The attribute name currently being built or just completed.
  private attrNameBuf = ''

  // Whether the current attribute value has any non-whitespace literal text.
  // Reset when an attribute value starts (opening quote) and consulted at
  // interpolation time to enforce the one-source-per-attribute rule.
  private attrValueLiteralHasText = false

  // Chunk index where the current attribute's first name character sits —
  // the start of the splice range for whole-attribute omission (boolean
  // attributes bound to a falsy read). Null outside attr parsing.
  private attrStartIdx: number | null = null
  // Set by omitCurrentAttribute(); consumed at the closing quote.
  private omitPending = false
  // The current attribute value as the browser will read it: literal text plus
  // every interpolated value, unescaped. A URL attribute is checked whole at its
  // closing quote, since a scheme can be split across interpolations.
  private attrValueRaw = ''
  // Chunk index just past the opening quote, where the value starts.
  private attrValueStartIdx: number | null = null

  // Content a directive gave the element it is on, written when the open tag
  // ends.
  private pendingContent: string | null = null

  constructor(private readonly state: RenderState) {}

  /** Give the element whose open tag is being written its content. */
  setContent(html: string): void {
    if (this.tagOpenInsertIdx === null) {
      throw new Error('stator: setContent called outside of an open tag')
    }
    if (this.pendingContent !== null) {
      throw new Error('stator: an element has one read:text or read:html')
    }
    this.pendingContent = html
  }

  /** The `>` of an open tag has been written. */
  private endOpenTag(): void {
    this.tagOpenInsertIdx = null
    if (this.pendingContent !== null) {
      this.chunks.push(this.pendingContent)
      this.pendingContent = null
    }
  }

  pushStatic(s: string): void {
    for (let i = 0; i < s.length; i++) {
      this.consume(s[i]!)
    }
  }

  /** Append raw HTML at the current position (text content only). */
  pushRaw(s: string): void {
    if (this.mode !== 'text' && this.mode !== 'attr_value_dq' && this.mode !== 'attr_value_sq') {
      throw new Error(`stator: cannot insert content at this position (parser mode: ${this.mode})`)
    }
    this.chunks.push(s)
  }

  /** Append an interpolated attribute value: `raw` as the browser will read
   *  it, `escaped` as it is written. */
  pushAttrValue(raw: string, escaped: string): void {
    this.pushRaw(escaped)
    this.attrValueRaw += raw
  }

  /** Blank a URL attribute whose assembled value carries a script scheme. */
  private guardUrlValue(): void {
    if (this.attrValueStartIdx === null || !isUrlAttribute(this.attrNameBuf)) return
    if (safeAttrUrl(this.attrValueRaw) === '') this.chunks.splice(this.attrValueStartIdx)
  }

  /** Classify the next interpolation's position based on current parser state. */
  positionForValue(): ValuePosition {
    if (this.mode === 'text') return { kind: 'text' }
    if (this.mode === 'attr_value_dq' || this.mode === 'attr_value_sq') {
      const elementId = this.ensureCurrentElementId()
      return {
        kind: 'attr-value',
        attrName: this.attrNameBuf,
        elementId,
        hasLiteralText: this.attrValueLiteralHasText,
      }
    }
    if (this.mode === 'in_tag' || this.mode === 'tag_name') {
      const elementId = this.ensureCurrentElementId()
      return { kind: 'directive', elementId }
    }
    if (this.mode === 'attr_name') {
      return {
        kind: 'invalid',
        reason: 'cannot interpolate inside an attribute name; use a directive instead',
      }
    }
    if (this.mode === 'attr_after_eq') {
      return {
        kind: 'invalid',
        reason: 'unquoted attribute values are not supported; wrap the value in quotes',
      }
    }
    return { kind: 'invalid', reason: `unexpected parser state: ${this.mode}` }
  }

  /**
   * Add an attribute to the current open tag.
   * Throws if not currently inside a tag-open.
   */
  addAttribute(name: string, value: string): ElementId {
    if (this.tagOpenInsertIdx === null) {
      throw new Error('stator: addAttribute called outside of an open tag')
    }
    const id = this.ensureCurrentElementId()
    this.chunks.splice(this.tagOpenInsertIdx, 0, ` ${name}="${escapeAttribute(value)}"`)
    this.tagOpenInsertIdx += 1
    if (this.attrStartIdx !== null) this.attrStartIdx += 1
    if (this.attrValueStartIdx !== null) this.attrValueStartIdx += 1
    return id
  }

  /**
   * Drop the attribute currently being parsed from the output — the whole
   * `name="value"` span — once its closing quote arrives. This is how a
   * boolean attribute bound to a falsy read() renders as ABSENT: by the time
   * the value is known, `name="` is already in the chunk stream, so omission
   * is a retroactive splice.
   */
  omitCurrentAttribute(): void {
    if (
      (this.mode !== 'attr_value_dq' && this.mode !== 'attr_value_sq') ||
      this.attrStartIdx === null
    ) {
      throw new Error('stator: omitCurrentAttribute called outside an attribute value')
    }
    this.omitPending = true
  }

  /**
   * Ensure the current open tag has a data-stator-id and return it.
   * Throws if not currently inside a tag-open.
   */
  ensureCurrentElementId(): ElementId {
    if (this.tagOpenInsertIdx === null) {
      throw new Error('stator: ensureCurrentElementId called outside of an open tag')
    }
    if (!this.currentElementId) {
      this.currentElementId = allocElementId(this.state)
      this.chunks.splice(this.tagOpenInsertIdx, 0, ` data-stator-id="${this.currentElementId}"`)
      this.tagOpenInsertIdx += 1
      if (this.attrStartIdx !== null) this.attrStartIdx += 1
      if (this.attrValueStartIdx !== null) this.attrValueStartIdx += 1
    }
    return this.currentElementId
  }

  toString(): string {
    return this.chunks.join('')
  }

  private consume(c: string): void {
    switch (this.mode) {
      case 'text':
        this.chunks.push(c)
        if (c === '<') this.mode = 'after_lt'
        return

      case 'after_lt':
        this.chunks.push(c)
        if (c === '/') {
          this.mode = 'closing_tag'
        } else if (isAlpha(c)) {
          this.mode = 'tag_name'
        } else {
          this.mode = 'text'
        }
        return

      case 'tag_name':
        if (isAlphaNum(c) || c === '-') {
          this.chunks.push(c)
          return
        }
        // tag name ends — record splice position before consuming this char
        this.tagOpenInsertIdx = this.chunks.length
        this.currentElementId = null
        this.mode = 'in_tag'
        this.handleInTag(c)
        return

      case 'in_tag':
        this.handleInTag(c)
        return

      case 'attr_name':
        if (isAlphaNum(c) || c === '-' || c === '_' || c === ':') {
          this.attrNameBuf += c
          this.chunks.push(c)
          return
        }
        if (c === '=') {
          this.chunks.push(c)
          this.mode = 'attr_after_eq'
          return
        }
        // attr name ended without '=' — boolean attribute or end of tag
        if (c === '>') {
          this.chunks.push(c)
          this.endOpenTag()
          this.currentElementId = null
          this.attrNameBuf = ''
          this.mode = 'text'
          return
        }
        this.chunks.push(c)
        this.attrNameBuf = ''
        this.mode = 'in_tag'
        return

      case 'attr_after_eq':
        if (c === '"') {
          this.chunks.push(c)
          this.attrValueLiteralHasText = false
          this.attrValueRaw = ''
          this.attrValueStartIdx = this.chunks.length
          this.mode = 'attr_value_dq'
          return
        }
        if (c === "'") {
          this.chunks.push(c)
          this.attrValueLiteralHasText = false
          this.attrValueRaw = ''
          this.attrValueStartIdx = this.chunks.length
          this.mode = 'attr_value_sq'
          return
        }
        // Unquoted attribute value — POC requires quotes, but be lenient on whitespace/>.
        if (c === '>' || isWhitespace(c)) {
          this.chunks.push(c)
          this.attrNameBuf = ''
          if (c === '>') {
            this.endOpenTag()
            this.currentElementId = null
            this.mode = 'text'
          } else {
            this.mode = 'in_tag'
          }
          return
        }
        // tolerate but treat as in_tag
        this.chunks.push(c)
        this.mode = 'in_tag'
        return

      case 'attr_value_dq':
        if (c === '"' && this.omitPending) {
          this.spliceOutCurrentAttribute()
          return
        }
        if (c === '"') {
          this.guardUrlValue()
          this.chunks.push(c)
          this.attrNameBuf = ''
          this.attrStartIdx = null
          this.attrValueStartIdx = null
          this.mode = 'in_tag'
          return
        }
        this.chunks.push(c)
        this.attrValueRaw += c
        if (!isWhitespace(c)) this.attrValueLiteralHasText = true
        return

      case 'attr_value_sq':
        if (c === "'" && this.omitPending) {
          this.spliceOutCurrentAttribute()
          return
        }
        if (c === "'") {
          this.guardUrlValue()
          this.chunks.push(c)
          this.attrNameBuf = ''
          this.attrStartIdx = null
          this.attrValueStartIdx = null
          this.mode = 'in_tag'
          return
        }
        this.chunks.push(c)
        this.attrValueRaw += c
        if (!isWhitespace(c)) this.attrValueLiteralHasText = true
        return

      case 'closing_tag':
        this.chunks.push(c)
        if (c === '>') this.mode = 'text'
        return
    }
  }

  private handleInTag(c: string): void {
    if (c === '>') {
      this.chunks.push(c)
      this.endOpenTag()
      this.currentElementId = null
      this.attrNameBuf = ''
      this.attrStartIdx = null
      this.mode = 'text'
      return
    }
    if (isWhitespace(c) || c === '/') {
      this.chunks.push(c)
      return
    }
    if (isAlpha(c) || c === '_' || c === ':' || c === '@') {
      this.attrNameBuf = c
      this.attrStartIdx = this.chunks.length
      this.chunks.push(c)
      this.mode = 'attr_name'
      return
    }
    this.chunks.push(c)
  }

  /** Remove chunks from the current attribute's start through now, plus the
   *  preceding whitespace separator if present. */
  private spliceOutCurrentAttribute(): void {
    const start = this.attrStartIdx!
    this.chunks.splice(start, this.chunks.length - start)
    this.omitPending = false
    this.attrNameBuf = ''
    this.attrStartIdx = null
    this.attrValueStartIdx = null
    this.mode = 'in_tag'
  }
}

function isAlpha(c: string): boolean {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
}
function isAlphaNum(c: string): boolean {
  return isAlpha(c) || (c >= '0' && c <= '9')
}
function isWhitespace(c: string): boolean {
  return c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f'
}

export function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function escapeAttribute(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}
