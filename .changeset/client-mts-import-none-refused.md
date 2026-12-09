---
"@spinajs/client": minor
---

`generateClientFiles({ fileExtension: '.mts', importExtension: 'none' })` now throws `generateClientFiles: importExtension 'none' needs fileExtension '.ts'; TypeScript does not resolve an extensionless import to .mts` before it generates anything, instead of returning files whose imports TypeScript cannot resolve. `spinajs generate:client --out <file>.mts --import-extension none` fails with the same message and writes nothing.
