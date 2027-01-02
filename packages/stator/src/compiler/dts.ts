import ts from 'typescript'
import { analyzeScriptClasses } from './client-script.ts'
import { splitStator } from './split.ts'
import { controlsTypeOf } from './virtual-code.ts'

/**
 * Generate a `<name>.stator.d.ts` for a component, giving callers real prop
 * types. TS resolves `import X from './x.stator'` to this specific `.d.ts` (which
 * beats the `*.stator` ambient wildcard), so `<X prop={...}/>` is type-checked.
 *
 * The `.d.ts` carries the component's frontmatter type imports (so the props
 * type's references resolve) plus the default-export signature derived from
 * `Stator.props<P>()` (+ a loose `children` bag when the body uses `<children>`).
 *
 * Routes don't get a `.d.ts` — they export `GET`, not a callable render
 * function — so `generateDts` returns null for `kind: 'route'`.
 */
export function generateDts(
  source: string,
  opts: { kind?: 'route' | 'component' } = {},
): string | null {
  if ((opts.kind ?? 'component') === 'route') return null

  const { frontmatter, template, scripts } = splitStator(source)
  const { hoisted } = extractFrontmatterTypes(frontmatter)
  const { propsT, needsReadResult } = statorPropsType(frontmatter, template, scripts)

  const lines = ["import type { HtmlFragment } from '@statorjs/stator/template'"]
  if (needsReadResult) lines.push(READ_RESULT_TYPE_IMPORT)
  if (hoisted) lines.push(hoisted)
  lines.push('')
  // The controls the template renders outside a form of its own, for a form
  // that renders it to be checked with them.
  const controls = controlsTypeOf(template)
  lines.push(
    controls
      ? `declare const _default: ((props: ${propsT}) => HtmlFragment) & { readonly __controls?: ${controls} }`
      : `declare const _default: (props: ${propsT}) => HtmlFragment`,
  )
  lines.push('export default _default')
  return `${lines.join('\n')}\n`
}

/** Brings `__SReadResult` into scope for a props type that references it. */
export const READ_RESULT_TYPE_IMPORT =
  "import type { ReadResult as __SReadResult } from '@statorjs/stator/template'"

/**
 * The component's props type — THE shared computation for the `.d.ts`
 * generator (tsc), the compiled shell's parameter (`compile()`) and the
 * language-server virtual emit (editor), islands included, so they can't
 * disagree. `needsReadResult` means the type references `__SReadResult<T>`,
 * which the caller must bring into scope.
 */
export function statorPropsType(
  frontmatter: string,
  template: string,
  scripts: string[],
): { propsT: string; needsReadResult: boolean } {
  const { propsType } = extractFrontmatterTypes(frontmatter)
  let propsT = componentPropsType(propsType, template)
  let needsReadResult = false

  // Client islands declare their attributes with `static attrs`, and their
  // shell's other props, optionally, with `Stator.props`. Each attr accepts its coerced kind OR a live `read()`
  // binding — the compiler lowers read() island props to live attr bindings,
  // so the type surface must admit both.
  const classes = scripts.length > 0 ? analyzeScriptClasses(scripts.join('\n')) : []
  if (classes.length > 0) {
    const attrs = new Map<string, string>()
    for (const cls of classes) {
      for (const [key, kind] of cls.staticAttrs) attrs.set(key, kind)
    }
    const fields = [...attrs]
      .map(([key, kind]) => `${key}?: ${kind} | __SReadResult<${kind}>`)
      .join('; ')
    needsReadResult = attrs.size > 0
    if (propsType) {
      // `Stator.props<P>()` in the fence declares the shell's own props; the
      // attrs come on top, and nothing else is accepted.
      if (attrs.size > 0) propsT = `(${propsT}) & { ${fields} }`
    } else if (attrs.size > 0) {
      // Declared attrs are typed strictly; the open tail admits the richer
      // props an island's SERVER-rendered markup may consume (they never
      // cross the attr wire, so `static attrs` can't know about them).
      propsT = `{ ${fields} } & { [prop: string]: unknown }`
    } else {
      // No declared attrs, but the hydrate contract still holds: an island's
      // server shell may consume any props its markup references. A closed
      // `Record<string, never>` here would reject every use site.
      propsT = '{ [prop: string]: unknown }'
    }
  }
  return { propsT, needsReadResult }
}

/**
 * The full props type for a component's public signature: the
 * `Stator.props<P>()` type argument (verbatim source text — inline literal or
 * a named reference), widened with a children bag when the body renders
 * `<children>`. A component that declares no props accepts none
 * (`Record<string, never>`). Shared by the `.d.ts` generator (tsc) and the
 * language-server virtual emit (editor), so the two can't disagree.
 */
export function componentPropsType(propsType: string | undefined, template: string): string {
  const usesChildren = /<children[\s/>]/.test(template)
  if (propsType) return usesChildren ? `${propsType} & { children?: any }` : propsType
  return usesChildren ? '{ children?: any }' : 'Record<string, never>'
}

/** Collect the import/type/interface declarations from frontmatter (for the
 *  `.d.ts` to re-state) and the `Stator.props<P>()` type argument. */
export function extractFrontmatterTypes(fm: string): {
  hoisted: string
  propsType?: string
} {
  if (!fm.trim()) return { hoisted: '' }
  const sf = ts.createSourceFile('fm.ts', fm, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const hoisted: string[] = []
  let propsType: string | undefined

  for (const stmt of sf.statements) {
    if (
      ts.isImportDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt)
    ) {
      hoisted.push(stmt.getText(sf))
      continue
    }
    const visit = (n: ts.Node): void => {
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        ts.isIdentifier(n.expression.expression) &&
        n.expression.expression.text === 'Stator' &&
        n.expression.name.text === 'props' &&
        n.typeArguments &&
        n.typeArguments.length > 0
      ) {
        propsType = n.typeArguments[0]!.getText(sf)
        return
      }
      ts.forEachChild(n, visit)
    }
    visit(stmt)
  }

  return { hoisted: hoisted.join('\n'), propsType }
}
