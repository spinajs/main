---
"@spinajs/compiler": patch
---

One helper each for import aliases, value-preserving wrappers, callee and property names, object-literal properties, nullish flags, type references and the doctor's service-by-token index. A decorator argument or a token key written as `<T>value` or `value!` is now read like the bare value, an empty `system.dirs` array behind `!` or `<T>` declares no dir, the authz flow pass follows a call through `as`, `satisfies` and `<T>` on its receiver, and an options object with a quoted key is read in `@Access`, `@SocketAccess` and `@SocketPolicyGroup`. Options objects and constants behind `!` or `<T>` are read too, and a `let` behind `!` no longer counts as a constant when access resource registrations are compared.
