# stator-vscode

## 1.4.7-next.0

### Patch Changes

- The bundled compiler reports a `defer()` inside a live arm or a row of `each()`. (6dc7c0c)
- The editor understands `Stator.machines((request) => [...])` and `Machine.at(key)` inside it: it types each binding as that machine's instance, and reports a machine with a key that is named without one. (ad06efe)
- The editor type-checks a `once:` directive as the `once()` call it stands for, and knows `once` as a template name. (4b96e83)
- The bundled compiler leaves the reads of a keyed list's row as written, so a row read in a component, an arm or a nested list is no longer reported as misplaced. (8341ff8)
- The bundled compiler no longer rewrites a row's read or checks where one is placed. (a49d7c0)
- The editor type-checks a `read:` directive as the `read()` call it stands for, with completions and errors at the directive's expression. (c3c9f90)

## 1.4.6

### Patch Changes

- A use of `Stator` on its own in a frontmatter fence, such as `const { response } = Stator`, is reported as an error at its line. `Stator` exists only as the left side of a member, so the page compiled and then threw `Stator is not defined` on its first request. ([#402](https://github.com/statorjs/stator/pull/402))

## 1.4.5

### Patch Changes

- A form bound with `machine.submit` is checked against its event. The compiler reads the form's controls, whose names and types are static in the template, and the editor and `stator check` compare them with the event's schema. A field the event needs and no control supplies is an error on the `<form>` tag. A control the event has no field for, and a control whose type cannot produce the field's type (a text input for a `number`, a `<select>` with an option the event does not accept), is an error on the control's `name`. A field the page fixed with `submit`'s second argument needs no control. A component with a literal `name` prop counts as a control of unknown type. A form whose control names are expressions, or whose controls are rendered inside a callback such as `.map(...)`, cannot be checked, and the compiler warns at the control that it is not. A `type="file"` input inside a form bound with `machine.submit` is a compile error that names the fix, since a machine event is JSON. (005d58e)
- The bundled compiler accepts `error:for` and `error:form` on an element, so a template that uses them is no longer reported as using an unsupported directive. ([#369](https://github.com/statorjs/stator/pull/369))

## 1.4.4

### Patch Changes

- A template that does not parse is a compile error. The compiler did not read the parser's own diagnostics, so an HTML comment, a closing tag with nothing open or an expression left unclosed compiled to markup nobody wrote: a comment printed on the page as text, an element closed in the wrong place. The first syntax error is now reported with its file, line and code frame.

  A template is JSX, so a comment is written `{/* … */}`. An HTML comment `<!-- … -->` is named in the error with that fix.

  The editor reports the same error as you type, since the language server runs the compiler for its diagnostics. ([#352](https://github.com/statorjs/stator/pull/352))

## 1.4.3

### Patch Changes

- The bundled compiler accepts `Stator.machines([...])` beside `Stator.reads([...])` in a route, and its advice names both spellings. ([#302](https://github.com/statorjs/stator/pull/302))
- The bundled compiler emits static attribute values as written and decodes entities in them. Nothing changes in the editor. ([#296](https://github.com/statorjs/stator/pull/296))

## 1.4.2

### Patch Changes

- 110b272: `stator check` and the language server warn about a plain conditional that is chosen once at render from a value that can change afterwards. `{found ? <PollPage /> : <NotFound />}` or `{isOwner && <Tools />}`, where the test comes from `Stator.request.claims()` or from a value read off a machine handle in the frontmatter, has no id scope of its own, so a later live update can land on the wrong elements until the page reloads. The warning points at the conditional and names the fix: `when(read(machine, …), …)`, which makes the branch part of the page's live state. It fires only when an arm holds a binding (`read()`, `each`/`when`/`match`, an `on:` handler) or a component; a test computed by a helper function isn't traced. It never fails the check.

## 1.4.1

### Patch Changes

- e2fe043: `stator check` and the language server now also warn when a `+` concatenation containing a `<script` tag is passed straight to `raw()`, such as `raw('<script>' + data + '</script>')`. Variables and function calls passed to `raw()` stay silent.
- a16aec0: A `Stator.*` marker in template markup (an interpolation, a prop or a directive value) is now a located compile error, so `stator dev`, `build` and `check` all report it instead of the page throwing `ReferenceError: Stator is not defined` at render. A route is told to assign the value to a const in the frontmatter; a component using a route-only marker is told to read it in the route and pass it down as a prop.

## 1.4.0

### Minor Changes

- d43dda6: The editor follows the Stator release installed in the project, not the one bundled in the extension. The language server finds the project's `@statorjs/stator`, and when it exports the editor contract (`@statorjs/stator/editor`, 3.0 and later) the `Stator.*` macros are typed from it, so each project sees its own release's API and the extension can update without moving it. Projects on earlier releases keep the macro types those releases had. An upgrade is picked up on the next edit.
- d68ad3f: An island's template is checked in the editor as the server shell it is: a fence binding misused in it, a misspelled `use()` field, and a `read()` fallback of the wrong type are underlined where they are written. `this.attrs` is typed from `static attrs`, and an island that declares its shell's props with `Stator.props<P>()` in the fence has them typed in the template.

### Patch Changes

- b624aa2: The bundled compiler now knows the compiled-shape contract stamp that published components carry. Nothing changes in the editor.
- 4913c40: Compile errors in `.stator` files are underlined in the right place in two cases that were off before: a template error that follows a `<script is:inline>` (it used to land on the script's line), and a frontmatter error in a fence that opens with blank lines (its column was shifted). The bundled compiler also gained source-map support for the runtime, which the extension does not use.
- 61e79b3: Compile errors inside an island's markup (an `on:click` with no handler, a misplaced directive) are underlined where they are written; before, they had no position and landed at the top of the file.
- 703594d: The bundled compiler emits typed `Stator.reads` handles and an optional props parameter for components without props. Editor behavior is unchanged.

## 1.4.0-next.3

### Minor Changes

- d68ad3f: An island's template is checked in the editor as the server shell it is: a fence binding misused in it, a misspelled `use()` field, and a `read()` fallback of the wrong type are underlined where they are written. `this.attrs` is typed from `static attrs`, and an island that declares its shell's props with `Stator.props<P>()` in the fence has them typed in the template.

## 1.4.0-next.2

### Patch Changes

- 703594d: The bundled compiler emits typed `Stator.reads` handles and an optional props parameter for components without props. Editor behavior is unchanged.

## 1.4.0-next.1

### Minor Changes

- d43dda6: The editor follows the Stator release installed in the project, not the one bundled in the extension. The language server finds the project's `@statorjs/stator`, and when it exports the editor contract (`@statorjs/stator/editor`, 3.0 and later) the `Stator.*` macros are typed from it, so each project sees its own release's API and the extension can update without moving it. Projects on earlier releases keep the macro types those releases had. An upgrade is picked up on the next edit.

### Patch Changes

- b624aa2: The bundled compiler now knows the compiled-shape contract stamp that published components carry. Nothing changes in the editor.
- 61e79b3: Compile errors inside an island's markup (an `on:click` with no handler, a misplaced directive) are underlined where they are written; before, they had no position and landed at the top of the file.

## 1.3.5-next.0

### Patch Changes

- 4913c40: Compile errors in `.stator` files are underlined in the right place in two cases that were off before: a template error that follows a `<script is:inline>` (it used to land on the script's line), and a frontmatter error in a fence that opens with blank lines (its column was shifted). The bundled compiler also gained source-map support for the runtime, which the extension does not use.

## 1.3.4

### Patch Changes

- e1ae3ba: The editor sees the right regions in a `.stator` file when tag text appears inside an expression, a string, a comment or the frontmatter: `<script>` or `<style>` text there is no longer taken for a component block (before, a frontmatter string containing `<script>` could leave the editor with an empty template). A string or template literal containing a `<script` tag passed straight to `raw()` now shows a warning, matching `stator check`.

## 1.3.3

### Patch Changes

- 29db995: The language server reports the compiler's new located errors: a misplaced `child="x"` marker, a dynamic attribute on an island root, and JSX (or any syntax error) in frontmatter, which the virtual TSX no longer models as valid code.

## 1.3.2

### Patch Changes

- 035b68b: Fixed the scoped-styles compiler to put the scope attribute INSIDE a `:where(...)` selector's own arguments instead of appending it after, so `:where(...)` keeps the zero specificity it's meant to guarantee. This changes the compiled CSS the extension shows (hover, diagnostics, virtual code) for any `.stator` component whose `<style>` block uses `:where()`.

## 1.3.2-next.0

### Patch Changes

- 035b68b: Fixed the scoped-styles compiler to put the scope attribute INSIDE a `:where(...)` selector's own arguments instead of appending it after, so `:where(...)` keeps the zero specificity it's meant to guarantee. This changes the compiled CSS the extension shows (hover, diagnostics, virtual code) for any `.stator` component whose `<style>` block uses `:where()`.

## 1.3.1

### Patch Changes

- 421e91e: Fix `Stator.response.headers` typing to match the real runtime value — a `Headers` instance, not `Record<string, string>`. The wrong ambient type let `Stator.response.headers['Location'] = x` typecheck cleanly while silently doing nothing at runtime (a bracket assignment on a real `Headers` object just creates a stray own JS property its internal storage never sees), while the correct fix is `.set('Location', x)`. Confirmed against a real app: this broke a shipped redirect feature with no error anywhere until something actually followed the redirect.

  Also closes two typed-attribute gaps found by the same app: `input` was missing `form=` (already present on `button`, the standard way to submit an element outside a `<form>`'s own DOM subtree), and `form` was missing `onsubmit=` (a plain native inline-handler attribute, distinct from the `on:submit={...}` Stator directive).

  In the editor: `Stator.response.headers['x'] = y` now correctly shows a red squiggle instead of looking fine; `<input form="...">` and `<form onsubmit="...">` no longer show a phantom one.

## 1.3.0

### Minor Changes

- 424ea40: The bundled compiler and language server understand island server fences: the fence typechecks in-editor with its imports deduped against the script's, and the capability and name-collision errors surface as located diagnostics.

## 1.2.2

### Patch Changes

- a568762: The bundled compiler surfaces the island-frontmatter error in-editor instead of silently discarding the fence.

## 1.2.1

### Patch Changes

- cd06c4e: The bundled per-element attribute types learn `<time datetime>`.

## 1.2.0

### Minor Changes

- 7adbfa8: The bundled compiler follows Stator 2.0: `bind:` is a located error with migration guidance, client-machine `read()` is the display path, and the one-bag `machine()` form is gone.

### Patch Changes

- 65b70dd: The bundled compiler shares the component props-type computation with the `.d.ts` generator (one implementation, seam-tested), and inherits the consolidated attribute/text value contracts.

## 1.1.0

### Minor Changes

- bc06fb5: The extension's bundled compiler now supports `{...rest}` attribute spread in templates — `<button {...rest}>` and `<Card {...rest} />` compile instead of raising a spread-not-supported error.
- 49ff735: The extension's bundled compiler now accepts `on:` directives on component tags (directive forwarding) instead of raising a "not valid on a component" error, and types the `Stator.forwarded()` accessor.
- 0e6eebd: The editor now flags typos on native HTML attributes — `<button typ=…>` is underlined instead of silently accepted — and understands components that extend a native element via `HTMLAttributes<Tag>`. Custom-element islands and SVG stay unchecked.

## 1.0.8

### Patch Changes

- 3fe4620: Bundled compiler update: `.stator` language support picks up the inline-whitespace fix, so an interpolation like `{count} unsaved` keeps its space. The extension bundles the Stator compiler at build time, so its shipped output tracks this fix — no editor-facing feature change.

## 1.0.7

### Patch Changes

- 9912f0c: Templates no longer show false syntax errors on HTML comments, `is:inline` scripts, and unclosed void elements. The language server applies HTML-to-TSX compatibility before typechecking, with exact source mappings — diagnostics land on the right characters.

## 1.0.6

### Patch Changes

- 4364f6e: Recognize the `defer` template construct in the editor: `defer(...)` is no longer reported as an undefined global, and a machine `read()` placed inside a `defer` arm is flagged inline as an error (matching the compiler's build-time check).

## 1.0.5

### Patch Changes

- f277286: Add a `vscode:prepublish` build hook so `vsce publish` and `ovsx publish` always rebuild the language-server bundle before packaging — publishing can no longer ship a stale `dist/`. (1.0.4 was published from a leftover pre-build and shipped without the frontmatter sync-scope language-server change; this cuts a fresh 1.0.5 carrying the current bundle.)

## 1.0.4

### Patch Changes

- a1e027d: Language server: frontmatter is now modelled as a synchronous function body in the editor, matching the runtime. The virtual-code emitter hoists imports/types to module scope and places the executable frontmatter inside the render function, so a top-level `await` (or `return`) in a `.stator` frontmatter is flagged as a TypeScript error in-editor instead of being silently accepted. Closes a divergence where the editor typechecked frontmatter at module scope — where top-level `await` is legal — while the runtime wraps it in a sync function.

Releases before changesets adoption are recorded below for a complete
history; new entries are generated by changesets and prepended above.

## 1.0.3

### Patch Changes

- Virtual-code emit injects only the template/client globals the author
  didn't already import, fixing false "Duplicate identifier 'raw'" editor
  diagnostics; client-component CSS scopes by descendant of the root so
  runtime-created island DOM matches scoped styles.

## 1.0.2

### Patch Changes

- Fully self-contained server bundle: the language server and its
  dependencies (including the CSS service, via an ESM alias) are bundled
  into the vsix. The 1.0.0/1.0.1 packaged server crashed on install because
  it externalized `typescript` and `vscode-css-languageservice`, which don't
  exist inside an installed extension.

## 1.0.1

### Patch Changes

- Ship the MIT LICENSE inside the vsix (the packager warns without it).

## 1.0.0

### Minor Changes

- First public release: syntax highlighting for `.stator` single-file
  components (frontmatter as TS, template as JSX, `<style>` as CSS,
  `<script>` as TS) plus a Volar-based language server — completions, hover,
  go-to-definition, typed component props, CSS support, and the compiler's
  own diagnostics as you type. Self-contained (bundled server + TypeScript);
  prefers the workspace's TypeScript when present. Published to the VS Code
  Marketplace and Open VSX.
