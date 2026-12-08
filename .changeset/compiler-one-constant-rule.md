---
"@spinajs/compiler": patch
---

A decorator argument, option or configuration schema read through a `let` or `var` is no longer taken from the variable's initializer, which may be reassigned before the decorator runs: it is unread (`CMP001`), as options objects and shorthand members already were. `@Access(…, { fields: x })` with a `let x` is recorded as filtering. A `token<T>()` held in a `let` or `var` is injected under `token:unresolved:<module>#<name>` with warning `CMP005`, not under the key of its first initializer.
