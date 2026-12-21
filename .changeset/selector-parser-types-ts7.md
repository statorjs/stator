---
'@statorjs/stator': patch
---

A project that type checks with TypeScript 7 got five errors from inside Stator, in `compiler/styles.ts`: one "Instantiations of the following types appear infinitely circular: 'Container', 'Diff'" and four implicit `any` parameters. They came from the types `postcss-selector-parser` shipped before 7.2.1, which TypeScript 7 rejects. Stator now requires `postcss-selector-parser` 7.2.1 or later, where the types are fixed. Scoped CSS output is unchanged.
