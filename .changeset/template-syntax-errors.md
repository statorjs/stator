---
'@statorjs/stator': patch
'stator-vscode': patch
---

A template that does not parse is a compile error. The compiler did not read the parser's own diagnostics, so an HTML comment, a closing tag with nothing open or an expression left unclosed compiled to markup nobody wrote: a comment printed on the page as text, an element closed in the wrong place. The first syntax error is now reported with its file, line and code frame.

A template is JSX, so a comment is written `{/* … */}`. An HTML comment `<!-- … -->` is named in the error with that fix.

The editor reports the same error as you type, since the language server runs the compiler for its diagnostics.
