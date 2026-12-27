import ts from 'typescript'
import { VOID_ELEMENTS } from '../template/void-elements.ts'

/** Names that hold no state a page could read, so a field read from one is
 *  never the source of a `read:` directive. */
const GLOBALS = new Set([
  'Math',
  'JSON',
  'Number',
  'String',
  'Boolean',
  'Object',
  'Array',
  'Date',
  'Intl',
  'BigInt',
  'Symbol',
  'RegExp',
  'Map',
  'Set',
  'URL',
  'URLSearchParams',
  'console',
  'globalThis',
])

export type ReadDirectiveResult =
  | { ok: true; source: string }
  /** `invalid` is an expression no directive takes. `none` and `several` are
   *  expressions with no one source to name. */
  | { ok: false; error: string; reason: 'invalid' | 'none' | 'several' }

export interface ReadDirectiveOptions {
  /** Names the file binds that cannot be a source, such as a namespace
   *  import (`import * as fmt`). */
  notSources?: ReadonlySet<string>
  /** Names that are a source when the expression uses one whole, with no
   *  field read from anything: a prop, or a parameter of a callback the
   *  directive sits in. */
  wholeSources?: ReadonlySet<string>
  /** What `read:html` wraps its expression in. */
  markup?: (expression: string) => string
}

const longForm = 'Write it as read(source, (s) => …).'

/**
 * Find the source of a `read:` directive's expression: the one free name in
 * it that a field is read from, or, where there is none, the one prop or
 * callback parameter it uses whole. The compiler has no types, so it does not
 * guess between two.
 */
export function sourceOfReadExpression(
  text: string,
  opts: ReadDirectiveOptions = {},
): ReadDirectiveResult {
  const sf = ts.createSourceFile(
    'e.tsx',
    `(${text});`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  const diagnostics = (sf as unknown as { parseDiagnostics: readonly ts.Diagnostic[] })
    .parseDiagnostics
  const statement = sf.statements[0]
  if (diagnostics.length > 0 || !statement || !ts.isExpressionStatement(statement)) {
    return { ok: false, error: 'read: needs one expression.', reason: 'invalid' }
  }

  const roots = new Set<string>()
  const bare = new Set<string>()
  let problem: string | undefined

  const bind = (name: ts.BindingName, into: Set<string>): void => {
    if (ts.isIdentifier(name)) into.add(name.text)
    else for (const el of name.elements) if (!ts.isOmittedExpression(el)) bind(el.name, into)
  }

  const visit = (node: ts.Node, bound: ReadonlySet<string>): void => {
    if (problem) return
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      const inner = new Set(bound)
      for (const p of node.parameters) bind(p.name, inner)
      ts.forEachChild(node.body, (c) => visit(c, inner))
      if (!ts.isBlock(node.body)) visit(node.body, inner)
      return
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const callee = node.expression.text
      if (callee === 'read') {
        problem =
          'read: already makes a read. Give it the expression alone, or use read() as it is.'
        return
      }
      if (callee === 'when' || callee === 'match' || callee === 'each' || callee === 'defer') {
        problem = `read: takes a value. ${callee}() renders markup and goes in the element's content.`
        return
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === 'send' || node.expression.name.text === 'submit')
    ) {
      problem = `read: takes a value to show. ${node.expression.name.text}() describes an event, which goes on on:.`
      return
    }
    if (
      ts.isAwaitExpression(node) ||
      ts.isDeleteExpression(node) ||
      ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken ||
          node.operator === ts.SyntaxKind.MinusMinusToken)) ||
      (ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment)
    ) {
      problem = 'read: takes an expression that only reads. This one assigns, deletes or awaits.'
      return
    }
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) {
      problem = "read: takes a value. Markup goes in the element's content."
      return
    }
    if (ts.isIdentifier(node)) {
      const parent = node.parent
      const name = node.text
      if (ts.isPropertyAccessExpression(parent) && parent.name === node) return
      if (ts.isPropertyAssignment(parent) && parent.name === node) return
      if (bound.has(name) || name === 'undefined') return
      if (
        (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
        parent.expression === node
      ) {
        if (!GLOBALS.has(name) && !opts.notSources?.has(name)) roots.add(name)
        return
      }
      if (
        (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
        parent.expression === node
      ) {
        return
      }
      bare.add(name)
      return
    }
    ts.forEachChild(node, (c) => visit(c, bound))
  }
  visit(statement.expression, new Set())
  if (problem) return { ok: false, error: problem, reason: 'invalid' }

  if (roots.size === 0) {
    const whole = [...bare].filter((name) => opts.wholeSources?.has(name))
    if (whole.length === 1) return { ok: true, source: whole[0]! }
    if (whole.length > 1) {
      const names = whole.map((n) => `'${n}'`).join(' and ')
      return {
        ok: false,
        reason: 'several',
        error: `read: cannot tell which of ${names} is the source. ${longForm} For both, read([a, b], (a, b) => …).`,
      }
    }
    const hint =
      bare.size === 1
        ? ` To read ${[...bare][0]} as a whole, write read(${[...bare][0]}, (s) => …).`
        : ` ${longForm}`
    return {
      ok: false,
      reason: 'none',
      error: `read: found nothing to read from: no name here has a field read from it.${hint}`,
    }
  }
  if (roots.size > 1) {
    const names = [...roots].map((n) => `'${n}'`).join(' and ')
    return {
      ok: false,
      reason: 'several',
      error: `read: cannot tell which of ${names} is the source. ${longForm} For both, read([a, b], (a, b) => …).`,
    }
  }
  return { ok: true, source: [...roots][0]! }
}

/** One piece of an expanded template: text the expansion wrote, or a run of
 *  the template as it was given. */
type Piece = string | readonly [start: number, end: number]

export interface ReadExpansion {
  /** The template with every `read:` directive written as a `read()` call. */
  code: string
  /** The runs of `code` that are the template's own text, and where each is
   *  in the template. Text the expansion wrote is in none of them. */
  runs: ReadonlyArray<{ at: number; source: number; length: number }>
  /** A position in `code` as a position in the template. A position in text
   *  the expansion wrote is the start of its directive. */
  toSource(position: number): number
  /** A directive that could not be expanded is left as written. `at` is its
   *  position in the template. */
  errors: ReadonlyArray<{ at: number; message: string }>
}

export interface ExpandOptions extends ReadDirectiveOptions {
  /** The file's props, which are sources when used whole. */
  props?: ReadonlySet<string>
  /** How `read:text` and `read:html` are written: left on the element with
   *  their read (`own`, the default), or as the element's child. */
  content?: 'own' | 'child'
}

const WRAP = 'const __t = (<>'

/** Comments and scripts are not JSX. They are blanked to spaces of the same
 *  length, so every position in what is parsed is a position in the template. */
function parseable(template: string): string {
  const blank = (m: string): string => ' '.repeat(m.length)
  return template
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/<script\b[\s\S]*?<\/script>/gi, blank)
    .replace(/^\s*<!doctype[^>]*>/i, blank)
}

const identity = (template: string): ReadExpansion => ({
  code: template,
  runs: [{ at: 0, source: 0, length: template.length }],
  toSource: (position) => position,
  errors: [],
})

/**
 * Write every `read:` directive in a template as the `read()` call it stands
 * for. `read:text={expr}` and `read:html={expr}` become the element's content,
 * and `read:<name>={expr}` the attribute or prop `<name>`. On a component
 * every target is a prop. The compiler and the type checker's view of a
 * template both go through here, so they cannot disagree on what a directive
 * means.
 *
 * A `once:` directive is written out the same way, as the `once()` call it
 * stands for: the value as it is when the page renders, with nothing bound.
 * Where its expression has one source, the call is given that source, so a
 * field of an entry is taken as a read of it would be. Where it has none, the
 * expression is the value.
 */
export function expandReadDirectives(template: string, opts: ExpandOptions = {}): ReadExpansion {
  if (!template.includes('read:') && !template.includes('once:')) return identity(template)
  const sf = ts.createSourceFile(
    'template.tsx',
    `${WRAP}${parseable(template)}</>);`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  const at = (position: number): number => position - WRAP.length
  const markup = opts.markup ?? ((expression) => `(${expression})`)
  const edits: Array<{ start: number; end: number; pieces: Piece[]; anchor: number }> = []
  const errors: Array<{ at: number; message: string }> = []

  const element = (
    opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
    params: ReadonlySet<string>,
  ): void => {
    const tag = opening.tagName.getText(sf)
    const isComponent = /^[A-Z]/.test(tag)
    const attributes = opening.attributes.properties
    const names = attributes.map((a) => (ts.isJsxAttribute(a) ? a.name.getText(sf) : ''))
    let content: string | undefined
    const mine: typeof edits = []
    const mineErrors: typeof errors = []

    for (const attribute of attributes) {
      if (!ts.isJsxAttribute(attribute)) continue
      const name = attribute.name
      if (!ts.isJsxNamespacedName(name)) continue
      const directive = name.namespace.text
      if (directive !== 'read' && directive !== 'once') continue
      const target = name.name.text
      const start = at(attribute.getStart(sf))
      const fail = (message: string): void => {
        mineErrors.push({ at: start, message: `stator: ${message}` })
      }
      const value = attribute.initializer
      if (directive === 'once') {
        if (!value || !ts.isJsxExpression(value) || !value.expression) {
          fail(
            `once:${target} takes an expression in braces: once:${target}={source.field}. A quoted value is already rendered once, so write ${target === 'text' || target === 'html' ? 'it as the content' : `${target}="…"`}.`,
          )
          continue
        }
        const range = [at(value.expression.getStart(sf)), at(value.expression.end)] as const
        const found = sourceOfReadExpression(template.slice(range[0], range[1]), {
          notSources: opts.notSources,
          wholeSources: new Set([...(opts.props ?? []), ...params]),
        })
        if (!found.ok && found.reason === 'invalid') {
          fail(
            found.error.startsWith('read: already makes a read')
              ? 'once: takes a value as it is now. A read() is live, so it is written as it is.'
              : found.error.replace(/^read:/, 'once:'),
          )
          continue
        }
        const call: Piece[] = found.ok
          ? [`once(${found.source}, (${found.source}) => (`, range, '))']
          : ['once(', range, ')']
        if (isComponent || (target !== 'text' && target !== 'html')) {
          if (names.includes(target) || names.includes(`read:${target}`)) {
            fail(`<${tag}> has ${target} twice. Keep one.`)
            continue
          }
          mine.push({
            start,
            end: at(attribute.end),
            pieces: [`${target}={`, ...call, '}'],
            anchor: start,
          })
          continue
        }
        if (content) {
          fail(`<${tag}> has both ${content} and once:${target}. Its content is one of them.`)
          continue
        }
        if (VOID_ELEMENTS.has(tag.toLowerCase())) {
          fail(`once:${target} fills an element, and <${tag}> has no content.`)
          continue
        }
        const parent = opening.parent
        const inner = ts.isJsxElement(parent)
          ? ([at(opening.end), at(parent.closingElement.getStart(sf))] as const)
          : undefined
        if (inner && template.slice(inner[0], inner[1]).trim() !== '') {
          fail(
            `once:${target} is the whole content of <${tag}>, which already has content. Remove one, or give the value an element of its own.`,
          )
          continue
        }
        const [open, close] = target === 'html' ? markup('\0').split('\0') : ['', '']
        const child: Piece[] = [`{${open}`, ...call, `${close}}`]
        // The directive goes, with the space before it, and the value is the
        // element's child.
        let from = start
        while (from > 0 && /\s/.test(template[from - 1]!)) from--
        mine.push({ start: from, end: at(attribute.end), pieces: [], anchor: start })
        if (inner) mine.push({ start: inner[0], end: inner[1], pieces: child, anchor: start })
        else {
          const end = at(opening.end)
          mine.push({ start: end - 2, end, pieces: ['>', ...child, `</${tag}>`], anchor: start })
        }
        content = `once:${target}`
        continue
      }
      if (!value || !ts.isJsxExpression(value) || !value.expression) {
        fail(
          value && ts.isStringLiteral(value)
            ? `read:${target} takes an expression in braces. A quoted value never changes, so write ${target === 'text' || target === 'html' ? 'it as the content' : `${target}="…"`}.`
            : `read:${target} needs a value: read:${target}={source.field}.`,
        )
        continue
      }
      const range = [at(value.expression.getStart(sf)), at(value.expression.end)] as const
      const found = sourceOfReadExpression(template.slice(range[0], range[1]), {
        notSources: opts.notSources,
        wholeSources: new Set([...(opts.props ?? []), ...params]),
      })
      if (!found.ok) {
        fail(found.error)
        continue
      }
      const s = found.source
      const asContent = !isComponent && (target === 'text' || target === 'html')
      if (!asContent) {
        if (names.includes(target)) {
          fail(`<${tag}> has both ${target} and read:${target}. Keep one.`)
          continue
        }
        if (target === 'class' && names.includes('class:list')) {
          fail(`<${tag}> has both class:list and read:class. Put the read in the class:list.`)
          continue
        }
        mine.push({
          start,
          end: at(attribute.end),
          pieces: [`${target}={read(${s}, (${s}) => (`, range, '))}'],
          anchor: start,
        })
        continue
      }
      if (content) {
        fail(`<${tag}> has both ${content} and read:${target}. Its content is one of them.`)
        continue
      }
      if (VOID_ELEMENTS.has(tag.toLowerCase())) {
        fail(
          `read:${target} fills an element, and <${tag}> has no content. For an input, read:value.`,
        )
        continue
      }
      const [open, close] = target === 'html' ? markup('\0').split('\0') : ['(', ')']
      const parent = opening.parent
      const inner = ts.isJsxElement(parent)
        ? ([at(opening.end), at(parent.closingElement.getStart(sf))] as const)
        : undefined
      if (inner && template.slice(inner[0], inner[1]).trim() !== '') {
        fail(
          `read:${target} is the whole content of <${tag}>, which already has content. Remove one, or give the value an element of its own.`,
        )
        continue
      }
      const call: Piece[] = [`{read(${s}, (${s}) => ${open}`, range, `${close})}`]
      if (opts.content !== 'child') {
        mine.push({
          start,
          end: at(attribute.end),
          pieces: [`read:${target}=`, ...call],
          anchor: start,
        })
      } else {
        // The directive goes, with the space before it, and its read is the
        // element's child.
        let from = start
        while (from > 0 && /\s/.test(template[from - 1]!)) from--
        mine.push({ start: from, end: at(attribute.end), pieces: [], anchor: start })
        if (inner) mine.push({ start: inner[0], end: inner[1], pieces: call, anchor: start })
        else {
          const end = at(opening.end)
          mine.push({ start: end - 2, end, pieces: ['>', ...call, `</${tag}>`], anchor: start })
        }
      }
      content = `read:${target}`
    }
    // One fault leaves the whole element as written, so what is emitted is
    // never half of what the author wrote.
    if (mineErrors.length > 0) errors.push(...mineErrors)
    else edits.push(...mine)
  }

  const bind = (name: ts.BindingName, into: Set<string>): void => {
    if (ts.isIdentifier(name)) into.add(name.text)
    else for (const el of name.elements) if (!ts.isOmittedExpression(el)) bind(el.name, into)
  }
  const visit = (node: ts.Node, params: ReadonlySet<string>): void => {
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      const inner = new Set(params)
      for (const p of node.parameters) bind(p.name, inner)
      ts.forEachChild(node, (c) => visit(c, inner))
      return
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) element(node, params)
    ts.forEachChild(node, (c) => visit(c, params))
  }
  visit(sf, new Set())
  if (edits.length === 0) return { ...identity(template), errors }

  edits.sort((a, b) => a.start - b.start || a.end - b.end)
  let code = ''
  const runs: Array<{ at: number; source: number; length: number }> = []
  const written: Array<{ at: number; length: number; anchor: number }> = []
  const copy = (start: number, end: number): void => {
    if (end <= start) return
    runs.push({ at: code.length, source: start, length: end - start })
    code += template.slice(start, end)
  }
  let cursor = 0
  for (const edit of edits) {
    copy(cursor, edit.start)
    for (const piece of edit.pieces) {
      if (typeof piece === 'string') {
        written.push({ at: code.length, length: piece.length, anchor: edit.anchor })
        code += piece
      } else copy(piece[0], piece[1])
    }
    cursor = edit.end
  }
  copy(cursor, template.length)

  const toSource = (position: number): number => {
    for (const run of runs) {
      if (position >= run.at && position < run.at + run.length) {
        return run.source + (position - run.at)
      }
    }
    for (const w of written) {
      if (position >= w.at && position < w.at + w.length) return w.anchor
    }
    return template.length
  }
  return { code, runs, toSource, errors }
}

/** The names a frontmatter takes out of `Stator.props()`:
 *  `const { row, cart: c } = Stator.props<…>()` gives `row` and `c`. */
export function propsIn(frontmatter: string): Set<string> {
  const names = new Set<string>()
  if (!frontmatter.includes('Stator.props')) return names
  const sf = ts.createSourceFile(
    'f.ts',
    frontmatter,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const decl of statement.declarationList.declarations) {
      const init = decl.initializer
      if (
        !init ||
        !ts.isCallExpression(init) ||
        init.expression.getText(sf) !== 'Stator.props' ||
        !ts.isObjectBindingPattern(decl.name)
      ) {
        continue
      }
      for (const el of decl.name.elements) {
        if (!el.dotDotDotToken && ts.isIdentifier(el.name)) names.add(el.name.text)
      }
    }
  }
  return names
}
/** Whether an expression is a value that never changes and holds no source:
 *  a literal, a function, a built-in made from such values, or an object or
 *  array of them. Anything that names another binding is not. */
function isInert(node: ts.Expression): boolean {
  if (
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    return isInert(node.expression)
  }
  if (
    ts.isStringLiteralLike(node) ||
    ts.isNumericLiteral(node) ||
    ts.isBigIntLiteral(node) ||
    ts.isRegularExpressionLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true
  }
  if (ts.isPrefixUnaryExpression(node)) return isInert(node.operand)
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return true
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.every((el) => !ts.isSpreadElement(el) && isInert(el))
  }
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every(
      (p) =>
        ts.isMethodDeclaration(p) ||
        (ts.isPropertyAssignment(p) &&
          !ts.isComputedPropertyName(p.name) &&
          isInert(p.initializer)),
    )
  }
  if (ts.isNewExpression(node)) {
    let callee: ts.Expression = node.expression
    while (ts.isPropertyAccessExpression(callee)) callee = callee.expression
    return (
      ts.isIdentifier(callee) &&
      GLOBALS.has(callee.text) &&
      (node.arguments ?? []).every((arg) => !ts.isSpreadElement(arg) && isInert(arg))
    )
  }
  return false
}

/**
 * The names a frontmatter binds that cannot be a source: a namespace import,
 * a function or class it declares, and a `const` whose value is plainly inert.
 * A named or default import is left out, since a collection is one.
 */
export function notSourcesIn(frontmatter: string): Set<string> {
  const sf = ts.createSourceFile(
    'f.ts',
    frontmatter,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const names = new Set<string>()
  for (const statement of sf.statements) {
    if (ts.isImportDeclaration(statement)) {
      const bindings = statement.importClause?.namedBindings
      if (bindings && ts.isNamespaceImport(bindings)) names.add(bindings.name.text)
    } else if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
      statement.name
    ) {
      names.add(statement.name.text)
    } else if (
      ts.isVariableStatement(statement) &&
      statement.declarationList.flags & ts.NodeFlags.Const
    ) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer && isInert(decl.initializer)) {
          names.add(decl.name.text)
        }
      }
    }
  }
  return names
}
