---
"@spinajs/compiler-api": patch
"@spinajs/compiler": patch
---

`owningPackage` also gives the version of the package. The reader of `@Schema(zodSchema)` uses it instead of its own search for the `package.json`.
