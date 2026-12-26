---
"@spinajs/codemods": minor
---

`spinajs upgrade --to 4` runs a fifth transform, `removed-names`. It writes a `TODO(spinajs-4)` above each named import of a name that is listed on the docs page "Removed names", and lists the names in the warnings of the run. The page says what to write instead. It does not rewrite code.
