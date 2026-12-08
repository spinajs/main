---
"@spinajs/compiler": patch
---

The entry-point options of `@SocketAccess(...ARGS)` (`allowAnonymous`, `resource`, `unfilteredInput`) are read through a spread of an array constant. A spread the compiler cannot read no longer drops them: the entry point is recorded as open and as skipping the input field filter, with the spread's source text as the reason and a `CMP001` note each.
