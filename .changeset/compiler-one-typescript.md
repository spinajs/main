---
"@spinajs/compiler-api": minor
"@spinajs/compiler": patch
---

`@spinajs/compiler-api` adds `docText` and the validating `readFragment`. The compiler takes `ts` from `@spinajs/compiler-api`; a lint rule forbids a value import of `typescript` in the compiler's sources and under `packages/*/src/compiler/`.
