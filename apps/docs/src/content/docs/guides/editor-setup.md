---
title: Editor setup
description: "Syntax highlighting and language intelligence for .stator files in VS Code."
sidebar:
  order: 15
---

The Stator VS Code extension gives `.stator` files syntax highlighting (frontmatter as TS, template as JSX, `<style>` as CSS, `<script>` as TS) and a Volar-based language server: completions, hover, go-to-definition, and diagnostics across all regions, from the TypeScript and CSS language services.

## Install

Search for "Stator" in your editor's extensions view, or install directly:

- **VS Code**: [`statorjs.stator-vscode` on the Marketplace](https://marketplace.visualstudio.com/items?itemName=statorjs.stator-vscode)
- **VSCodium / Cursor / Gitpod / Theia / code-server**: [`statorjs/stator-vscode` on Open VSX](https://open-vsx.org/extension/statorjs/stator-vscode)
- **Manual**: grab the `.vsix` from the [latest release](https://github.com/statorjs/stator/releases/latest) and use *Extensions → ⋯ → Install from VSIX*.

The extension is self-contained: it bundles the language server and TypeScript. When your workspace has its own `typescript` installed, templates type-check against that version.

The same goes for Stator itself. What the editor accepts for the `Stator.*` macros comes from the `@statorjs/stator` installed in your project, not from the extension, so a project sees the API of the release it is on, and the extension can update without changing that. The extension's bundled compiler only reads a file's structure, and it accepts the syntax of every supported release. When an API is renamed or removed, `stator check` (which runs your project's own Stator) is what reports it. Projects on releases older than 3.0 get the macro types those releases had.

## Project setup the tooling expects

Two things carry types from your components to their imports, and a `create-stator` project has both:

- **`stator-env.d.ts`** is the ambient `*.stator` module declaration, so TypeScript can type `import Page from './page.stator'`.
- **`stator check`** (`pnpm check`) starts with a step named `syncTypes`, which generates a `.stator/types/` mirror with a `.d.ts` file for each component. Imports of your components then get their own prop types in place of the permissive fallback. Run it after adding components.

### Template internals in CI

`syncTypes` also emits every template's virtual TSX, the same code your editor type-checks, under `.stator/check/`. Opt a project in and plain `tsc --noEmit` covers the inside of templates as well. A frontmatter prop destructured under the wrong name is then a compile error in CI and not a `ReferenceError` at run time:

```jsonc
// tsconfig.json
{
  "compilerOptions": {
    "rootDirs": [".", ".stator/types", ".stator/check"]
  },
  "include": ["**/*.ts", "**/*.stator", ".stator/check/**/*.tsx"]
}
```

A project that skips the tsconfig entries is unaffected, and the emitted files are ignored.

## Other editors

The language server works with any editor. `@statorjs/language-server` ships a `stator-language-server` binary that speaks LSP over stdio. In an editor with an LSP client, point the client at the binary and associate the `stator` language id with `*.stator`. The TextMate grammar in `editors/vscode/syntaxes/` works in any TextMate-compatible highlighter.

A client you configure by hand must supply two things that the extension supplies for you. The server fails without either:

- Launch the binary with **`--stdio`**, or it exits with `Connection input stream is not set`.
- Pass **`initializationOptions.typescript.tsdk`**, a path to a directory containing `typescript.js`. Without it the server refuses to initialize.

See the [Neovim setup recipe](/recipes/neovim-setup/) for a complete worked example. The same two requirements apply to Helix, Zed, and Emacs.

## Troubleshooting

**"The Stator Language Server crashed 5 times… will not be restarted"** in the Output panel: once the language client reaches this limit it stops retrying for the rest of the session, and that state survives extension updates. After installing a new extension version, **fully quit and reopen the editor**. A window reload or an extension-host restart is not always enough.

To watch the server: `View → Output` → "Stator Language Server" in the dropdown. For request-level tracing, set `"stator.trace.server": "verbose"` in settings.
