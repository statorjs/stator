---
"stator-vscode": patch
---

A use of `Stator` on its own in a frontmatter fence, such as `const { response } = Stator`, is reported as an error at its line. `Stator` exists only as the left side of a member, so the page compiled and then threw `Stator is not defined` on its first request.
