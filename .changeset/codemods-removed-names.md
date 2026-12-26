---
"@spinajs/codemods": minor
---

`spinajs upgrade --to 4` runs a fifth transform, `removed-names`. It writes a `TODO(spinajs-4)` above each named import of a name that 4.0 removed, with what to write instead, and lists the import in the warnings of the run. It does not rewrite code.
