import ts from 'typescript'
import { emitClientModule } from './client-emit.ts'
import {
  analyzeClient,
  analyzeScriptClasses,
  type ClientDirective,
  isCustomElementTag,
  pascalToKebab,
} from './client-script.ts'
import { contractPragma } from './contract.ts'
import { CompileError, type DiagnosticLocation, locAt, parseDiagnosticsOf } from './diagnostics.ts'
import { READ_RESULT_TYPE_IMPORT, statorPropsType } from './dts.ts'
import {
  ISLAND_SHELL_EXTRAS,
  importLine,
  TEMPLATE_AUTHOR_GLOBALS,
  TEMPLATE_LOWERING_TARGETS,
} from './emit-names.ts'
import { scopeHash } from './hash.ts'
import { decodeJsxEntities, type LowerMeta, lowerTemplate } from './lower.ts'
import {
  canMark,
  finalizeSourceMap,
  inlineSourceMapComment,
  markVerbatim,
  type SourceMapV3,
  splice,
  stripMarks,
} from './source-map.ts'
import { splitStator } from './split.ts'
import { scopeCss } from './styles.ts'

/**
 * Assemble a `.stator` source into the server `.ts` module the runtime
 * consumes, plus its scoped CSS and, for an island, the client entry module.
 *
 * Frontmatter handling:
 *   - import / type / interface declarations hoist to the module top
 *   - the template runtime primitives are auto-injected (authors write JSX +
 *     `{read(...)}`, never `import ... from '@statorjs/stator/template'` for these)
 *   - other statements (notably `const { x } = Stator.props<P>()`) move inside
 *     the rendered function, with `Stator.props<P>()` rewritten to the `props`
 *     parameter and `P` lifted to the parameter's type
 */

export interface CompileResult {
  /** The server render module source (shell render for a client component). */
  serverCode: string
  /** Per-component scope hash (the `data-s-<hash>` marker uses it). */
  scopeHash: string
  /** Scoped CSS, emitted as is by the dev server and the build. Empty when
   *  there's no `<style>`. */
  css: string
  /** Raw client `<script>` regions, as authored. */
  scripts: string[]
  /** True when this `.stator` is a client component (whole-file custom element). */
  isClient: boolean
  /** The generated client entry module — the `StatorElement` subclass
   *  + `setup()` + `defineElement`. Empty for server components. */
  clientCode: string
  /** Custom-element tag this client component defines (e.g. `quantity-stepper`),
   *  or undefined for a server component. */
  clientTag?: string
  /** The map from `serverCode` back to the `.stator` source, when
   *  `sourceMap` was asked for (also inlined at the end of `serverCode`). */
  map?: SourceMapV3
  /** The map from `clientCode` back to the source, for an island compiled
   *  with `sourceMap` (also inlined at the end of `clientCode`). */
  clientMap?: SourceMapV3
}

type PropsType = ReturnType<typeof statorPropsType>

const PRIMITIVES_IMPORT = importLine(
  [...TEMPLATE_AUTHOR_GLOBALS, ...TEMPLATE_LOWERING_TARGETS],
  '@statorjs/stator/template',
)

const SHELL_PRIMITIVES_IMPORT = importLine(
  [...TEMPLATE_AUTHOR_GLOBALS, ...TEMPLATE_LOWERING_TARGETS, ...ISLAND_SHELL_EXTRAS],
  '@statorjs/stator/template',
)

export interface CompileOptions {
  /** Stable id for the component (file path). Used for the scope hash so the
   *  hash is stable across edits to unrelated files; falls back to the source.
   *  Also the diagnostics file path. */
  id?: string
  /** Whether this file is a route page or a reusable component. Gates the
   *  frontmatter capability matrix (request/response, reads, props, pragmas).
   *  Defaults to 'component'. The dev server and the build set it from the directory. */
  kind?: 'route' | 'component'
  /** Resolve a component identifier (used in this file) to the named regions it
   *  declares, for cross-file `child="x"` validation. The dev server and the build
   *  supply this (reads sibling `.stator` files). Omitted → validation skipped. */
  resolveRegions?: (componentName: string) => Set<string> | null
  /** Map `serverCode` back to this source: frontmatter statements line for
   *  line, template expressions and component calls at their position. The
   *  map is inlined as a trailing `sourceMappingURL` comment (esbuild chains
   *  it through its own transform) and returned as `map`. `source` is the
   *  map's `sources` entry — whatever path its consumer resolves the
   *  `.stator` file by. An island maps both halves: its shell (server fence
   *  and template) in `serverCode`, its script and directive wiring in
   *  `clientCode`. */
  sourceMap?: { source: string }
  /** Stamp the compiled-shape contract (see `contract.ts`) on line 1 of the
   *  emitted module(s), naming `compiler` as the version that produced them.
   *  The build and `build:lib` stamp; the dev loader need not. */
  stamp?: { compiler: string }
}

export function compile(source: string, opts: CompileOptions = {}): CompileResult {
  const {
    frontmatter,
    frontmatterOffset,
    template,
    styles,
    scripts,
    scriptOffsets,
    scriptContentOffsets,
    templateOffset,
  } = splitStator(source)
  const marks = opts.sourceMap != null && canMark(source)
  const kind = opts.kind ?? 'component'

  const hasStyles = styles.length > 0
  const hash = scopeHash(opts.id ?? source)
  const scopeAttr = hasStyles ? `data-s-${hash}` : undefined

  // An inline `<script>` makes this a *client component* (a whole-file custom
  // element) — a different compile path entirely. It must export a
  // `StatorElement`; one that doesn't is a malformed component, not literal
  // markup, so we surface it rather than silently dropping the script.
  const script = scripts.join('\n')
  if (script.trim()) {
    if (analyzeScriptClasses(script).length > 0) {
      // The island's SERVER FENCE: runs per shell render, on the
      // server only, with its bindings in template scope. The <script>
      // never sees it, in either direction.
      const fm = processFrontmatter(
        frontmatter,
        'island',
        source,
        frontmatterOffset,
        opts.id,
        marks,
      )
      const island = compileClient(template, script, {
        hash,
        scopeAttr,
        styles,
        file: opts.id,
        fm,
        frontmatter,
        source,
        templateOffset,
        marks,
        scriptAt: marks && scripts.length === 1 ? scriptContentOffsets[0] : undefined,
        props: statorPropsType(frontmatter, template, scripts),
      })
      if (opts.stamp) {
        const pragma = contractPragma(opts.stamp.compiler)
        island.serverCode = `${pragma}\n${island.serverCode}`
        island.clientCode = `${pragma}\n${island.clientCode}`
      }
      if (!opts.sourceMap) return island
      const server = finalizeSourceMap(island.serverCode, source, opts.sourceMap.source)
      const client = finalizeSourceMap(island.clientCode, source, opts.sourceMap.source)
      return {
        ...island,
        serverCode: `${server.code}${inlineSourceMapComment(server.map)}\n`,
        map: server.map,
        clientCode: `${client.code}${inlineSourceMapComment(client.map)}\n`,
        clientMap: client.map,
      }
    }
    throw new CompileError(
      `stator: this <script> exports no StatorElement subclass. An inline <script> in a ` +
        `.stator file is compiled as a client component — add ` +
        `\`export class … extends StatorElement { … }\`. To emit a literal script instead, ` +
        `mark it \`<script is:inline>…</script>\` (verbatim inline) or use ` +
        `\`<script src="…">\` (external file).`,
      locAt(source, scriptOffsets[0] ?? 0, opts.id),
    )
  }

  const meta: LowerMeta = {
    usesChildren: false,
    regions: new Set(),
    components: new Set(),
    customElements: new Set(),
    refs: new Set(),
  }
  const htmlExpr = lowerTemplate(template, {
    scopeAttr,
    frontmatter,
    source,
    templateOffset,
    file: opts.id,
    kind,
    meta,
    resolveRegions: opts.resolveRegions,
    marks,
  })
  const css = hasStyles ? scopeCss(styles.join('\n'), hash) : ''

  const fm = processFrontmatter(frontmatter, kind, source, frontmatterOffset, opts.id, marks)
  let serverCode =
    kind === 'route'
      ? emitRoute(fm, htmlExpr, meta)
      : emitComponent(fm, htmlExpr, meta, statorPropsType(frontmatter, template, scripts))
  if (opts.stamp) serverCode = `${contractPragma(opts.stamp.compiler)}\n${serverCode}`
  let map: SourceMapV3 | undefined
  if (opts.sourceMap) {
    ;({ code: serverCode, map } = finalizeSourceMap(serverCode, source, opts.sourceMap.source))
    serverCode += `${inlineSourceMapComment(map)}\n`
  }

  return {
    serverCode,
    ...(map ? { map } : {}),
    scopeHash: hash,
    css,
    scripts,
    isClient: false,
    clientCode: '',
  }
}

/**
 * Compile a client component: its template root is the custom element, the
 * `<script>` defines the matching class. Produces (i) a server shell render
 * module — `(props) => HtmlFragment` rendering the custom-element tag with the
 * declared attrs + inner shell (markers + children) — and (ii) the client entry
 * module (the `StatorElement` subclass + wiring).
 */
function compileClient(
  template: string,
  script: string,
  ctx: {
    hash: string
    scopeAttr?: string
    styles: string[]
    file?: string
    /** The island's processed server fence — empty parts when absent. */
    fm?: FrontmatterParts
    /** The fence as written. */
    frontmatter?: string
    /** Original source, for located collision diagnostics. */
    source?: string
    /** Offset of the template body in `source`. */
    templateOffset?: number
    /** Drop source-map marks in both halves (see `source-map.ts`). */
    marks?: boolean
    /** Where the script starts in `source`, when it is mapped. */
    scriptAt?: number
    /** The shell's props type, as the `.d.ts` declares it. */
    props: PropsType
  },
): CompileResult {
  const classes = analyzeScriptClasses(script)
  const root = extractClientRoot(template, ctx)

  // Name-match validation (both directions, hyphen rule).
  const tags = new Set([root.tag])
  analyzeClient(script, tags, { file: ctx.file })

  const cls = classes.find((c) => pascalToKebab(c.name) === root.tag)

  if (ctx.fm) assertNoFenceValueInScript(ctx.fm, script, ctx)

  // A fence binding sharing a name with a `use()` field is ambiguous by
  // construction (client wiring keys template identifiers on the use-field
  // set) — a located error, not a precedence rule.
  if (ctx.fm && cls) {
    const fenceNames = fenceBindingNames(ctx.fm)
    for (const field of cls.useFields.keys()) {
      if (fenceNames.has(field)) {
        throw new CompileError(
          `stator: "${field}" is both a fence binding and a use() field — the template ` +
            `couldn't tell the server value from the client machine. Rename one.`,
          ctx.source ? locAt(ctx.source, 0, ctx.file) : undefined,
        )
      }
    }
  }
  if (!cls) {
    // analyzeClient validated the tag↔class match just above; reaching here is a bug.
    throw new CompileError(
      `stator: internal — no exported class matches root <${root.tag}> after name validation`,
    )
  }

  // Lower the inner shell in client mode: collect bind:/on:, strip them, inject
  // markers. Plain expressions (props access, maps with nested JSX, read())
  // flow through to the SHELL and evaluate server-side per use — the hydrate
  // pattern; see the client-components guide.
  const directives: ClientDirective[] = []
  const meta: LowerMeta = {
    usesChildren: false,
    regions: new Set(),
    components: new Set(),
    customElements: new Set(),
    refs: new Set(),
  }
  // Client components scope styles by DESCENDANT of the root (the class may
  // create DOM at runtime — per-element attrs could never reach it), so the
  // inner template needs no per-element stamping: only the root carries the
  // scope attribute.
  const innerExpr = lowerTemplate(root.inner, {
    file: ctx.file,
    frontmatter: ctx.frontmatter,
    kind: 'island',
    meta,
    client: { useFields: new Set(cls.useFields.keys()), members: cls.members, directives },
    // The root's children, located in the source: located diagnostics, and
    // marks on the shell's expressions when mapping.
    source: ctx.source,
    templateOffset: root.innerOffset,
    marks: ctx.marks,
  })

  const css = ctx.styles.length
    ? scopeCss(ctx.styles.join('\n'), ctx.hash, { strategy: 'descendant', rootTag: root.tag })
    : ''

  // Server shell module: <tag {attrs}{scope}>{inner}</tag>.
  const attrDecl = `{ ${[...cls.staticAttrs].map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ')} }`
  const rootScope = ctx.scopeAttr ? ` data-s-${ctx.hash}` : ''
  const serverCode = [
    SHELL_PRIMITIVES_IMPORT,
    ...(ctx.props.needsReadResult ? [READ_RESULT_TYPE_IMPORT] : []),
    ...(ctx.fm?.hoisted ? [ctx.fm.hoisted] : []),
    '',
    // Declared shell props may be required, so only an open shell defaults.
    `export default function (props: ${ctx.props.propsT}${ctx.fm?.propsType ? '' : ' = {}'}) {`,
    // The fence body runs here — per shell render, server only, ahead of
    // the template so its bindings are in scope for the interpolations.
    ...(ctx.fm?.body ? [ctx.fm.body] : []),
    `  const __inner = ${innerExpr}`,
    `  const __attrs = clientShellAttrs(props, ${attrDecl}, ${JSON.stringify(root.rootAttrs)})`,
    `  return createHtmlFragment(\`<${root.tag}\${__attrs}${rootScope}>\` + __inner.html + \`</${root.tag}>\`)`,
    '}',
    '',
  ].join('\n')

  const clientCode = emitClientModule({
    script,
    element: { tag: root.tag, className: cls.name },
    directives,
    members: cls.members,
    scriptAt: ctx.scriptAt,
    typedAttrs: cls.staticAttrs.size > 0,
    fenceTypes: ctx.frontmatter ? fenceTypesFor(ctx.frontmatter, script) : [],
  })

  return {
    serverCode,
    scopeHash: ctx.hash,
    css,
    scripts: [script],
    isClient: true,
    clientCode,
    clientTag: root.tag,
  }
}

/** Static attributes authored on a client component's ROOT element — its own
 *  base `class`, `hidden`, ARIA, `data-*`. These are carried across the
 *  split-and-reassemble so a component can style/flag its own root; the use site
 *  merges them under its props (FINDINGS #4). Namespaced directives (class:list,
 *  on:) and expression-valued attrs are not static and are skipped here. */
/** The island root's own attributes: static only. The shell renders the root
 *  from the use site's props, so a dynamic value here has nothing to bind to —
 *  rather than silently dropping it, say so. */
function staticRootAttrs(
  tag: string,
  attrs: ts.JsxAttributes,
  sf: ts.SourceFile,
  at: (node: ts.Node) => DiagnosticLocation | undefined,
): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {}
  for (const attr of attrs.properties) {
    const isStatic =
      ts.isJsxAttribute(attr) &&
      !ts.isJsxNamespacedName(attr.name) &&
      (attr.initializer === undefined || ts.isStringLiteral(attr.initializer))
    if (!isStatic) {
      throw new CompileError(
        `stator: <${tag} ${attr.getText(sf)}> — attributes on an island's root must be static ` +
          `(a string literal or a bare boolean). The root is rendered by the shell from the use ` +
          `site's props; a dynamic value belongs on an inner element, or declare it with ` +
          `\`static attrs\` and pass it from the use site.`,
        at(attr),
      )
    }
    const name = attr.name.getText(sf)
    // Decoded as JSX reads it, so the shell renders what a plain element would.
    out[name] =
      attr.initializer === undefined
        ? true
        : decodeJsxEntities((attr.initializer as ts.StringLiteral).text)
  }
  return out
}

/** Parse a client template, returning the custom-element root tag, its inner
 *  source (its children), and the root's own static attributes. Enforces "root
 *  must be the custom element". */
function extractClientRoot(
  template: string,
  ctx: { file?: string; source?: string; templateOffset?: number },
): {
  tag: string
  inner: string
  /** Where `inner` starts in the source, when the source is known. */
  innerOffset?: number
  rootAttrs: Record<string, string | boolean>
} {
  const { file } = ctx
  const prefix = 'const __t = (<>'
  const wrapped = `${prefix}${template}</>);`
  const sf = ts.createSourceFile('t.tsx', wrapped, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const at = (node: ts.Node): DiagnosticLocation | undefined =>
    ctx.source != null && ctx.templateOffset != null
      ? locAt(ctx.source, ctx.templateOffset + (node.getStart(sf) - prefix.length), file)
      : undefined
  let fragment: ts.JsxFragment | undefined
  const find = (n: ts.Node): void => {
    if (ts.isJsxFragment(n)) {
      fragment = n
      return
    }
    ts.forEachChild(n, find)
  }
  find(sf)
  const elements = (fragment?.children ?? []).filter(
    (c) => ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c),
  )
  if (elements.length !== 1) {
    throw new CompileError(
      'stator: a client component must have a single custom-element root.',
      file ? { file, line: 1, column: 1, frame: '' } : undefined,
    )
  }
  const rootEl = elements[0]!
  if (ts.isJsxSelfClosingElement(rootEl)) {
    const tag = rootEl.tagName.getText(sf)
    requireCustomRoot(tag, file)
    return { tag, inner: '', rootAttrs: staticRootAttrs(tag, rootEl.attributes, sf, at) }
  }
  const el = rootEl as ts.JsxElement
  const tag = el.openingElement.tagName.getText(sf)
  requireCustomRoot(tag, file)
  const inner = wrapped.slice(el.openingElement.getEnd(), el.closingElement.getStart())
  const innerOffset =
    ctx.templateOffset != null
      ? ctx.templateOffset + (el.openingElement.getEnd() - prefix.length)
      : undefined
  return {
    tag,
    inner,
    innerOffset,
    rootAttrs: staticRootAttrs(tag, el.openingElement.attributes, sf, at),
  }
}

function requireCustomRoot(tag: string, file?: string): void {
  if (!isCustomElementTag(tag)) {
    throw new CompileError(
      `stator: a client component's root must be a custom element (a hyphenated tag like ` +
        `<my-widget>), found <${tag}>. A nested custom element under server chrome isn't allowed.`,
      file ? { file, line: 1, column: 1, frame: '' } : undefined,
    )
  }
}

interface FrontmatterParts {
  hoisted: string
  body: string
  propsType?: string
  /** Route only: the machine identifiers from `Stator.machines([...])` (or
   *  its deprecated old name `Stator.reads`). */
  reads: string[]
  /** Route only: the function given to `Stator.machines`, as written, when
   *  the page's machines depend on the request. */
  machinesFn?: string
  /** Route only: pragma flags (`// @stator live`). */
  pragmas: Set<string>
  /** Route only: the frontmatter reads `Stator.request.session`, or hands the
   *  request on whole, so the page may read who is looking. */
  readsSession?: boolean
}

const VALID_PRAGMAS = new Set(['live'])

/**
 * Split frontmatter into hoisted declarations (imports/types) and function-body
 * statements, rewriting the `Stator.*` markers per file kind and enforcing the
 * capability matrix.
 *
 * Component and island: `Stator.props<P>()` → `props` (an island's `P` is its
 * shell's props, on top of its `static attrs`). Route/request/response/pragmas
 * are errors. Route: `Stator.machines([A,B])` (or its deprecated old name
 * `Stator.reads`) RHS → `[__ctx[A.name] as …, __ctx[B.name] as …]` (and `[A,B]`
 * captured for the `machines:` config); `Stator.request` → `__req`;
 * `Stator.response` → `__ctx.response`. `Stator.props` is an error.
 */
function processFrontmatter(
  fm: string,
  kind: 'route' | 'component' | 'island',
  source: string,
  fmStart: number,
  file?: string,
  marks = false,
): FrontmatterParts {
  const pragmas = parsePragmas(fm, kind, source, fmStart, file)
  if (!fm.trim()) return { hoisted: '', body: '', reads: [], pragmas }

  const sf = ts.createSourceFile('fm.ts', fm, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const hoisted: string[] = []
  const body: string[] = []
  let propsType: string | undefined
  const reads: string[] = []
  // Which spelling the fence used first; mixing the two is an error.
  let machinesMacro: 'machines' | 'reads' | undefined
  let machinesFn: string | undefined
  let readsSession = false

  const locInFm = (node: ts.Node): DiagnosticLocation =>
    locAt(source, fmStart + node.getStart(sf), file)

  // The fence is plain TypeScript (ScriptKind.TS): a bare `<p>` lexes as an
  // old-style type assertion, so JSX here would otherwise surface only as
  // esbuild's `Expected ")" but found "return"` on the emitted module, while
  // the editor's TSX model accepts it. Report syntax errors here, with the one
  // targeted hint for that shape.
  const syntax = parseDiagnosticsOf(sf)
  if (syntax.length > 0) {
    const jsx = findJsxLikeAssertion(sf)
    if (jsx) {
      throw new CompileError(
        "stator: JSX isn't allowed in frontmatter — it's plain TypeScript. Markup belongs in " +
          'the template (use when()/match() for conditional content); a different page for a ' +
          'not-found case cascades to routes/404.stator.',
        locInFm(jsx),
      )
    }
    const d = syntax[0]!
    throw new CompileError(
      `stator: frontmatter syntax error — ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`,
      locAt(source, fmStart + d.start, file),
    )
  }

  for (const stmt of sf.statements) {
    if (
      ts.isImportDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt)
    ) {
      const text = stmt.getText(sf)
      hoisted.push(marks ? markVerbatim(text, fmStart + stmt.getStart(sf)) : text)
      continue
    }

    const stmtStart = stmt.getStart(sf)
    const repls: Array<[start: number, end: number, replacement: string]> = []
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && isStatorCall(n, 'props')) {
        if (kind === 'route') {
          throw new CompileError(
            'stator: Stator.props() is not available in a route page (a route has no parent props). ' +
              'Use Stator.machines([...]) (Stator.reads before 3.1) to access machines.',
            locInFm(n),
          )
        }
        if (n.typeArguments && n.typeArguments.length > 0) {
          propsType = n.typeArguments[0]!.getText(sf)
        }
        repls.push([n.getStart(sf), n.getEnd(), 'props'])
        return
      }
      const macro =
        ts.isCallExpression(n) && isStatorCall(n, 'machines')
          ? 'machines'
          : ts.isCallExpression(n) && isStatorCall(n, 'reads')
            ? 'reads'
            : undefined
      if (macro && ts.isCallExpression(n)) {
        if (kind !== 'route') {
          throw new CompileError(
            `stator: Stator.${macro}() is only available in a route page. ` +
              'A component receives machines as props.',
            locInFm(n),
          )
        }
        if (machinesMacro && machinesMacro !== macro) {
          throw new CompileError(
            'stator: this route uses both Stator.machines and Stator.reads — keep ' +
              'Stator.machines (Stator.reads is its old name).',
            locInFm(n),
          )
        }
        machinesMacro = macro
        const arg = n.arguments[0]
        // `Machine.at(key)` names one instance of a machine with a key.
        const instanceOf = (el: ts.Expression): ts.Expression | undefined =>
          ts.isCallExpression(el) &&
          ts.isPropertyAccessExpression(el.expression) &&
          el.expression.name.text === 'at'
            ? el.expression.expression
            : undefined
        // Typed as the editor types them, so compiled output a package ships
        // typechecks in the consuming app. The cast is erased at runtime.
        const typed = (el: ts.Expression, value: string, id: string): string =>
          ts.isIdentifier(el) || ts.isPropertyAccessExpression(el)
            ? `${value} as __InstanceOf<typeof ${id}>`
            : value

        // A function of the request: `Stator.machines((request) => [A, B.at(k)])`.
        // It is lifted out of the page whole, and called before the render
        // starts, so every instance it names is ready first.
        if (arg && (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg))) {
          const list = ts.isArrowFunction(arg) ? machinesListOf(arg) : undefined
          if (!list) {
            throw new CompileError(
              `stator: the function given to Stator.${macro} is an arrow that returns its array ` +
                `directly: Stator.${macro}((request) => [Cart, Orders.at(request.params.org)]). It ` +
                'has no body of statements. It names the machines the request needs and does ' +
                'nothing else, and the page reads its machines from it when it is compiled.',
              locInFm(arg),
            )
          }
          const outside = frontmatterNameUsedIn(arg, sf)
          if (outside?.text === 'Stator') {
            throw new CompileError(
              `stator: the function given to Stator.${macro} uses a Stator marker. Inside it the ` +
                'request is its argument: (request) => [Orders.at(request.params.org)]. The ' +
                'markers belong to the frontmatter, which runs after it.',
              locInFm(outside),
            )
          }
          if (outside) {
            throw new CompileError(
              `stator: the function given to Stator.${macro} uses "${outside.text}", which the ` +
                'frontmatter declares. It runs before the frontmatter does, to say which machines ' +
                'the request needs, so it is given the request and takes nothing else from the ' +
                'page. Read what it needs from its request.',
              locInFm(outside),
            )
          }
          const heads = list.elements.map((el) => instanceOf(el) ?? el)
          // It names instances and does nothing else: a key is read from the
          // request, and nothing but the request is called.
          const roots = requestNamesOf(arg)
          for (const el of list.elements) {
            const head = instanceOf(el) ?? el
            if (!isMachineReference(head)) {
              throw new CompileError(
                `stator: the function given to Stator.${macro} returns machines: each item is a ` +
                  `machine, or Machine.at(key). "${el.getText(sf)}" is neither.`,
                locInFm(el),
              )
            }
            if (!instanceOf(el)) continue
            const call = el as ts.CallExpression
            const problem =
              call.arguments.length === 1 ? keyProblem(call.arguments[0]!, roots) : call
            if (problem) {
              throw new CompileError(
                `stator: a key is read from the request, and "${problem.getText(sf)}" is not that. ` +
                  `The function given to Stator.${macro} runs for every request the page takes, ` +
                  'so it only reads: the request and what is on it, a constant, and ?? for a ' +
                  "fallback. A key that needs changing into another shape is the key schema's " +
                  'job, on the machine.',
                locInFm(problem),
              )
            }
          }
          const ids = heads.map((el) => el.getText(sf))
          reads.push(...ids)
          machinesFn = arg.getText(sf)
          const bound = `[${heads.map((el, i) => typed(el, `__m[${i}]`, ids[i]!)).join(', ')}]`
          repls.push([n.getStart(sf), n.getEnd(), bound])
          return
        }

        if (!arg || !ts.isArrayLiteralExpression(arg)) {
          throw new CompileError(
            `stator: Stator.${macro}(...) takes an array of machines, or a function of the ` +
              'request that returns one',
            locInFm(n),
          )
        }
        const keyed = arg.elements.find((el) => instanceOf(el))
        if (keyed) {
          throw new CompileError(
            `stator: ${keyed.getText(sf)} names an instance for this request, so the page's ` +
              `machines are a function of it: Stator.${macro}((request) => [` +
              `${arg.elements.map((el) => el.getText(sf)).join(', ')}]), with the key read from ` +
              'request.',
            locInFm(keyed),
          )
        }
        const ids = arg.elements.map((el) => el.getText(sf))
        reads.push(...ids)
        const bound = `[${arg.elements.map((el, i) => typed(el, `__ctx[${ids[i]}.name]`, ids[i]!)).join(', ')}]`
        repls.push([n.getStart(sf), n.getEnd(), bound])
        return
      }
      if (ts.isCallExpression(n) && isStatorCall(n, 'forwarded')) {
        if (kind === 'island') {
          throw new CompileError(
            "stator: Stator.forwarded() is not available in an island's fence.",
            locInFm(n),
          )
        }
        if (kind === 'route') {
          throw new CompileError(
            'stator: Stator.forwarded() is only available in a component — it reads a directive ' +
              'forwarded from a parent (`<Child on:click={h}/>`), and a route has no parent.',
            locInFm(n),
          )
        }
        const arg = n.arguments[0]
        if (!arg) {
          throw new CompileError(
            "stator: Stator.forwarded(name) takes a directive name, e.g. Stator.forwarded('on:click')",
            locInFm(n),
          )
        }
        // The parent packs component-level directives into a reserved `$directives`
        // prop; this reads one back so the author can re-attach it where they like.
        repls.push([n.getStart(sf), n.getEnd(), `props.$directives?.[${arg.getText(sf)}]`])
        return
      }
      if (ts.isPropertyAccessExpression(n) && isStatorMember(n, 'request')) {
        requireRoute('Stator.request', kind, locInFm(n))
        if (mayReadSession(n)) readsSession = true
        repls.push([n.getStart(sf), n.getEnd(), '__req'])
        return
      }
      if (ts.isPropertyAccessExpression(n) && isStatorMember(n, 'response')) {
        requireRoute('Stator.response', kind, locInFm(n))
        repls.push([n.getStart(sf), n.getEnd(), '__ctx.response'])
        return
      }
      // `Stator` exists only as the left side of a member: each member is
      // rewritten where it is written, and nothing named `Stator` is there
      // when the page runs.
      if (ts.isIdentifier(n) && n.text === 'Stator' && isBareStator(n)) {
        throw new CompileError(
          'stator: `Stator` is not a value, so it cannot be destructured, assigned or passed on. ' +
            'Write the member where it is used, as in `Stator.response.status = 404` or ' +
            '`const { params } = Stator.request`.',
          locInFm(n),
        )
      }
      ts.forEachChild(n, visit)
    }
    visit(stmt)
    const text = splice(stmt.getText(sf), stmtStart, repls, marks ? (p) => fmStart + p : undefined)
    body.push(`  ${text}`)
  }

  return {
    hoisted: hoisted.join('\n'),
    body: body.join('\n'),
    propsType,
    reads,
    ...(machinesFn ? { machinesFn } : {}),
    pragmas,
    ...(readsSession ? { readsSession } : {}),
  }
}

/** Top-level names a fence declares — imports (default/named/namespace),
 *  consts/lets, functions, classes — for the fence-vs-use()-field collision
 *  check. Parsed from the processed parts (hoisted + body). */
const wordIn = (name: string, text: string): boolean =>
  new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(text)

/**
 * The fence's type declarations an island's `<script>` refers to, as source
 * text for the client module: type aliases, interfaces, and `import type`
 * names (narrowed to the ones used). Types erase, so the browser never loads
 * what they name. Followed to a fixpoint, since a copied alias may name
 * another fence type; a name the script declares itself is the script's.
 */
export function fenceTypesFor(frontmatter: string, script: string): string[] {
  if (!frontmatter.trim()) return []
  const sf = ts.createSourceFile(
    'fm.ts',
    frontmatter,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  interface Decl {
    names: string[]
    emit(used: string[]): string
  }
  const decls: Decl[] = []
  for (const stmt of sf.statements) {
    if (ts.isTypeAliasDeclaration(stmt) || ts.isInterfaceDeclaration(stmt)) {
      decls.push({ names: [stmt.name.text], emit: () => stmt.getText(sf) })
    } else if (ts.isImportDeclaration(stmt) && stmt.importClause) {
      const c = stmt.importClause
      const from = stmt.moduleSpecifier.getText(sf)
      if (c.isTypeOnly && c.name) {
        const name = c.name.text
        decls.push({ names: [name], emit: () => `import type ${name} from ${from}` })
      }
      if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) {
        if (!c.isTypeOnly) continue
        const name = c.namedBindings.name.text
        decls.push({ names: [name], emit: () => `import type * as ${name} from ${from}` })
      } else if (c.namedBindings) {
        const specs = c.namedBindings.elements.filter((s) => c.isTypeOnly || s.isTypeOnly)
        if (specs.length === 0) continue
        decls.push({
          names: specs.map((s) => s.name.text),
          emit: (used) =>
            `import type { ${specs
              .filter((s) => used.includes(s.name.text))
              .map((s) =>
                s.propertyName ? `${s.propertyName.text} as ${s.name.text}` : s.name.text,
              )
              .join(', ')} } from ${from}`,
        })
      }
    }
  }
  if (decls.length === 0) return []
  const own = declaredNames(
    ts.createSourceFile('script.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS),
  )
  const used = new Map<Decl, Set<string>>()
  let text = script
  for (let grew = true; grew; ) {
    grew = false
    for (const d of decls) {
      for (const name of d.names) {
        if (own.has(name) || used.get(d)?.has(name) || !wordIn(name, text)) continue
        if (!used.has(d)) used.set(d, new Set())
        used.get(d)!.add(name)
        grew = true
      }
    }
    text = script + [...used].map(([d, names]) => d.emit([...names])).join('\n')
  }
  return decls.filter((d) => used.has(d)).map((d) => d.emit([...used.get(d)!]))
}

/** Every name a module binds, at any depth: imports, declarations, parameters. */
function declaredNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>()
  const bind = (n: ts.BindingName): void => {
    if (ts.isIdentifier(n)) names.add(n.text)
    else for (const el of n.elements) if (ts.isBindingElement(el)) bind(el.name)
  }
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) || ts.isParameter(n)) bind(n.name)
    else if (
      (ts.isFunctionDeclaration(n) ||
        ts.isFunctionExpression(n) ||
        ts.isClassDeclaration(n) ||
        ts.isClassExpression(n) ||
        ts.isTypeAliasDeclaration(n) ||
        ts.isInterfaceDeclaration(n) ||
        ts.isEnumDeclaration(n) ||
        ts.isImportClause(n) ||
        ts.isImportSpecifier(n) ||
        ts.isNamespaceImport(n) ||
        ts.isTypeParameterDeclaration(n)) &&
      n.name
    ) {
      names.add(n.name.text)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return names
}

/**
 * The fence runs on the server and the `<script>` in the browser: a value the
 * fence binds does not exist in the script. Without this the script fails in
 * the browser with a bare ReferenceError, or in `stator check` with "Cannot
 * find name" pointing at nothing that explains it.
 */
function assertNoFenceValueInScript(
  fm: FrontmatterParts,
  script: string,
  ctx: { source?: string; file?: string; scriptAt?: number },
): void {
  const values = fenceBindingNames(fm, { values: true })
  if (values.size === 0) return
  const sf = ts.createSourceFile(
    'script.ts',
    script,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const own = declaredNames(sf)
  const visit = (n: ts.Node): void => {
    if (ts.isTypeNode(n) && !ts.isTypeQueryNode(n)) return
    if (ts.isIdentifier(n) && values.has(n.text) && !own.has(n.text) && isValueUse(n)) {
      const base = ctx.scriptAt ?? ctx.source?.indexOf(script) ?? -1
      throw new CompileError(
        `stator: "${n.text}" is bound in this island's fence, which runs on the server. The ` +
          '<script> runs in the browser and cannot see it: import or declare it in the <script> ' +
          'as well, or hand the value over as an attribute (`static attrs`).',
        ctx.source && base >= 0 ? locAt(ctx.source, base + n.getStart(sf), ctx.file) : undefined,
      )
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
}

/** An identifier read as a value, not a property or member name. */
function isValueUse(id: ts.Identifier): boolean {
  const p = id.parent
  if (ts.isPropertyAccessExpression(p) || ts.isQualifiedName(p)) return p.getChildAt(0) === id
  if (ts.isPropertyAssignment(p)) return p.name !== id
  if (ts.isBindingElement(p)) return p.name !== id && p.propertyName !== id
  if (
    ts.isPropertyDeclaration(p) ||
    ts.isMethodDeclaration(p) ||
    ts.isGetAccessorDeclaration(p) ||
    ts.isSetAccessorDeclaration(p) ||
    ts.isPropertySignature(p) ||
    ts.isMethodSignature(p) ||
    ts.isLabeledStatement(p) ||
    ts.isBreakOrContinueStatement(p) ||
    ts.isImportSpecifier(p) ||
    ts.isExportSpecifier(p) ||
    ts.isEnumMember(p) ||
    ts.isJsxAttribute(p)
  ) {
    return false
  }
  return true
}

function fenceBindingNames(fm: FrontmatterParts, opts: { values?: boolean } = {}): Set<string> {
  const names = new Set<string>()
  const sf = ts.createSourceFile(
    'fence.ts',
    stripMarks(`${fm.hoisted}\n${fm.body}`),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const bind = (n: ts.BindingName): void => {
    if (ts.isIdentifier(n)) names.add(n.text)
    else for (const el of n.elements) if (ts.isBindingElement(el)) bind(el.name)
  }
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.importClause) {
      const c = stmt.importClause
      // `values`: a type-only import binds nothing at runtime.
      if (opts.values && c.isTypeOnly) continue
      if (c.name) names.add(c.name.text)
      if (c.namedBindings) {
        if (ts.isNamespaceImport(c.namedBindings)) names.add(c.namedBindings.name.text)
        else
          for (const s of c.namedBindings.elements) {
            if (!(opts.values && s.isTypeOnly)) names.add(s.name.text)
          }
      }
    } else if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) bind(d.name)
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      names.add(stmt.name.text)
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      names.add(stmt.name.text)
    }
  }
  return names
}

function emitComponent(
  fm: FrontmatterParts,
  htmlExpr: string,
  meta: LowerMeta,
  props: PropsType,
): string {
  // A component without declared props still takes the call's empty props object.
  const param =
    fm.propsType || meta.usesChildren ? `props: ${props.propsT}` : `_props: ${props.propsT} = {}`

  const lines = [PRIMITIVES_IMPORT]
  if (props.needsReadResult) lines.push(READ_RESULT_TYPE_IMPORT)
  if (fm.hoisted) lines.push(fm.hoisted)
  lines.push('')
  lines.push(`export default function (${param}) {`)
  if (fm.body) lines.push(fm.body)
  lines.push(`  return ${htmlExpr}`)
  lines.push('}')
  return `${lines.join('\n')}\n`
}

function emitRoute(fm: FrontmatterParts, htmlExpr: string, _meta: LowerMeta): string {
  const lines = [PRIMITIVES_IMPORT, "import { defineRoute } from '@statorjs/stator/server'"]
  if (fm.reads.length > 0) {
    lines.push("import type { InstanceOf as __InstanceOf } from '@statorjs/stator/template'")
  }
  if (fm.hoisted) lines.push(fm.hoisted)
  lines.push('')
  lines.push('export const GET = defineRoute({')
  if (fm.machinesFn) {
    lines.push(`  machines: ${fm.machinesFn},`)
    lines.push(`  __machines: [${fm.reads.join(', ')}],`)
  } else {
    lines.push(`  machines: [${fm.reads.join(', ')}],`)
  }
  if (fm.pragmas.has('live')) lines.push('  live: true,')
  // A page that reads who is looking is given the viewer's session reference,
  // which has to be found before the page renders.
  if (fm.readsSession) lines.push('  session: true,')
  lines.push(fm.machinesFn ? '  render: (__ctx, __req, __m) => {' : '  render: (__ctx, __req) => {')
  if (fm.body) lines.push(fm.body)
  lines.push(`    return ${htmlExpr}`)
  lines.push('  },')
  lines.push('})')
  return `${lines.join('\n')}\n`
}

/** Parse `// @stator <flag>` comment pragmas from the frontmatter text. */
function parsePragmas(
  fm: string,
  kind: 'route' | 'component' | 'island',
  source: string,
  fmStart: number,
  file?: string,
): Set<string> {
  const out = new Set<string>()
  const re = /\/\/\s*@stator\s+(\S+)/g
  for (const m of fm.matchAll(re)) {
    const flag = m[1]!
    if (!VALID_PRAGMAS.has(flag)) {
      throw new CompileError(
        `stator: unknown pragma "// @stator ${flag}". Known flags: ${[...VALID_PRAGMAS].join(', ')}.`,
        locAt(source, fmStart + m.index, file),
      )
    }
    if (kind !== 'route') {
      throw new CompileError(
        `stator: "// @stator ${flag}" is only valid in a route page, not a component.`,
        locAt(source, fmStart + m.index, file),
      )
    }
    out.add(flag)
  }
  return out
}

function requireRoute(
  what: string,
  kind: 'route' | 'component' | 'island',
  loc: DiagnosticLocation,
): void {
  if (kind !== 'route') {
    throw new CompileError(
      `stator: ${what} is only available in a route page, not a component. ` +
        `Read it in the route and pass the value down as a prop.`,
      loc,
    )
  }
}

/** The node a `<p>` or `<NotFound>` becomes when parsed as TS: a type assertion
 *  whose type is a bare identifier reference. A generic arrow (`<T>(a: T) => a`)
 *  is not one, so it stays legal. */
function findJsxLikeAssertion(sf: ts.SourceFile): ts.TypeAssertion | undefined {
  let found: ts.TypeAssertion | undefined
  const visit = (n: ts.Node): void => {
    if (found) return
    if (
      ts.isTypeAssertionExpression(n) &&
      ts.isTypeReferenceNode(n.type) &&
      ts.isIdentifier(n.type.typeName) &&
      !n.type.typeArguments
    ) {
      found = n
      return
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return found
}

/** True when an identifier `Stator` is used as a value on its own: anything
 *  but the left side of a member access. A property or a declaration that
 *  happens to be named `Stator`, and a mention in a type, are not uses. */
function isBareStator(id: ts.Identifier): boolean {
  const parent = id.parent
  if (ts.isPropertyAccessExpression(parent)) return false
  if (ts.isTypeNode(parent) || ts.isQualifiedName(parent)) return false
  if (ts.isPropertyAssignment(parent) && parent.name === id) return false
  if (ts.isBindingElement(parent)) return parent.propertyName !== id && parent.name !== id
  if (ts.isVariableDeclaration(parent) && parent.name === id) return false
  if (ts.isParameter(parent) && parent.name === id) return false
  return true
}

function isStatorCall(call: ts.CallExpression, member: string): boolean {
  return ts.isPropertyAccessExpression(call.expression) && isStatorMember(call.expression, member)
}

/**
 * Whether a use of `Stator.request` may read the viewer's session. A member
 * read names what it takes, and so does a destructuring that names each part.
 * A request handed on whole, or destructured with a rest, may be read for
 * anything, so it counts.
 */
function mayReadSession(request: ts.PropertyAccessExpression): boolean {
  const parent = request.parent
  if (ts.isPropertyAccessExpression(parent) && parent.expression === request) {
    return parent.name.text === 'session'
  }
  if (ts.isVariableDeclaration(parent) && parent.initializer === request) {
    if (!ts.isObjectBindingPattern(parent.name)) return true
    return parent.name.elements.some((el) => {
      if (el.dotDotDotToken) return true
      const name = el.propertyName ?? el.name
      return !ts.isIdentifier(name) || name.text === 'session'
    })
  }
  return true
}

function isStatorMember(e: ts.PropertyAccessExpression, member: string): boolean {
  return ts.isIdentifier(e.expression) && e.expression.text === 'Stator' && e.name.text === member
}

/** The array a machines function returns: the body of `(request) => [...]`.
 *  A body of statements has none, since statements are what it may not have. */
function machinesListOf(fn: ts.ArrowFunction): ts.ArrayLiteralExpression | undefined {
  let body: ts.Node = fn.body
  while (ts.isParenthesizedExpression(body)) body = body.expression
  return ts.isArrayLiteralExpression(body) ? body : undefined
}

/** The names a machines function gives the request: its parameter, or what it
 *  takes out of it, as in `({ params, claims }) => …`. */
function requestNamesOf(fn: ts.ArrowFunction | ts.FunctionExpression): Set<string> {
  const names = new Set<string>()
  const collect = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) names.add(name.text)
    else for (const el of name.elements) if (!ts.isOmittedExpression(el)) collect(el.name)
  }
  for (const param of fn.parameters) collect(param.name)
  return names
}

/** A machine as it is named in the list: an import, or a member of one. */
function isMachineReference(node: ts.Expression): boolean {
  return (
    ts.isIdentifier(node) ||
    (ts.isPropertyAccessExpression(node) && isMachineReference(node.expression))
  )
}

/** Whether an expression is the request, or something read off it. */
function isOnRequest(node: ts.Expression, roots: ReadonlySet<string>): boolean {
  if (ts.isIdentifier(node)) return roots.has(node.text)
  if (
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node) ||
    ts.isCallExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isParenthesizedExpression(node)
  ) {
    return isOnRequest(node.expression, roots)
  }
  return false
}

/**
 * The first part of a key that is more than a read of the request, or
 * `undefined` when the whole key is one. What a key may be made of: the
 * request and what is on it, a method of the request such as
 * `request.claims<T>()`, a constant, a literal, a template of those, and `??`
 * or `||` between them. Anything else that is called could do work, and the
 * function runs for every request the page takes.
 */
function keyProblem(node: ts.Expression, roots: ReadonlySet<string>): ts.Node | undefined {
  if (
    ts.isStringLiteralLike(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.NullKeyword ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    ts.isIdentifier(node)
  ) {
    return undefined
  }
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return keyProblem(node.expression, roots)
  }
  if (ts.isPropertyAccessExpression(node)) return keyProblem(node.expression, roots)
  if (ts.isElementAccessExpression(node)) {
    return keyProblem(node.expression, roots) ?? keyProblem(node.argumentExpression, roots)
  }
  if (ts.isCallExpression(node)) {
    // Only the request is called: its own methods say what it carries.
    if (!ts.isPropertyAccessExpression(node.expression) || !isOnRequest(node.expression, roots)) {
      return node
    }
    for (const arg of node.arguments) {
      const problem = keyProblem(arg, roots)
      if (problem) return problem
    }
    return keyProblem(node.expression.expression, roots)
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind
    if (op !== ts.SyntaxKind.QuestionQuestionToken && op !== ts.SyntaxKind.BarBarToken) return node
    return keyProblem(node.left, roots) ?? keyProblem(node.right, roots)
  }
  if (ts.isTemplateExpression(node)) {
    for (const span of node.templateSpans) {
      const problem = keyProblem(span.expression, roots)
      if (problem) return problem
    }
    return undefined
  }
  return node
}

/**
 * The first name a machines function reads that the frontmatter declares, or
 * a `Stator` marker inside it. The function is lifted out of the page and
 * called before the frontmatter runs, so neither exists where it does.
 */
function frontmatterNameUsedIn(
  fn: ts.ArrowFunction | ts.FunctionExpression,
  sf: ts.SourceFile,
): ts.Identifier | undefined {
  const declared = new Set<string>(['Stator'])
  const collect = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) declared.add(name.text)
    else for (const el of name.elements) if (!ts.isOmittedExpression(el)) collect(el.name)
  }
  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) collect(decl.name)
    } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name) {
      declared.add(stmt.name.text)
    }
  }
  // Names the function declares for itself hide the frontmatter's.
  const own = new Set<string>()
  const collectOwn = (node: ts.Node): void => {
    if (ts.isParameter(node) || ts.isVariableDeclaration(node)) {
      const names: string[] = []
      const walk = (name: ts.BindingName): void => {
        if (ts.isIdentifier(name)) names.push(name.text)
        else for (const el of name.elements) if (!ts.isOmittedExpression(el)) walk(el.name)
      }
      walk(node.name)
      for (const name of names) own.add(name)
    }
    ts.forEachChild(node, collectOwn)
  }
  collectOwn(fn)

  let found: ts.Identifier | undefined
  const visit = (node: ts.Node): void => {
    if (found) return
    if (ts.isIdentifier(node)) {
      const parent = node.parent
      const isMemberName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        ts.isTypeReferenceNode(parent) ||
        ts.isQualifiedName(parent)
      if (!isMemberName && declared.has(node.text) && !own.has(node.text)) found = node
      return
    }
    // Types name nothing at runtime.
    if (ts.isTypeNode(node)) return
    ts.forEachChild(node, visit)
  }
  visit(fn.body)
  return found
}
