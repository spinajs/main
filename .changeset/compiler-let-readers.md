---
"@spinajs/compiler": patch
---

Three more readers take a value only from a `const`, as the rest of the build does since the one-constant rule: the key of a `token<T>()` read from a dependency's original source (a `let` key part or a `let` token is `token:unresolved:…` with `CMP005`), an exported `<Class>JsonSchema` of a zod 4 `@Schema` (a `let` export is `SCH004`, not published), and a socket contract (`let C = defineContract<T>()` is not recorded, and a controller bound to it gets `SOCK004`).
