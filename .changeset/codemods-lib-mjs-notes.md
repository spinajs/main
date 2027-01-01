---
"@spinajs/codemods": patch
---

The TODO comments of the `lib-mjs-imports` codemod are written like those of the other codemods: a file with Windows line endings no longer gets comment lines that end in a single `\n`, and the comment goes above the JSDoc of the statement. In a file an earlier version marked below a JSDoc, a new run adds the comment once more above it.
