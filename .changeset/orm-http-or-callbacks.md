---
"@spinajs/orm-http": patch
---

Filters at an `or` level with the `in`, `nin`, `exists`, `n-exists`, `in-set` or `nin-set` operator compile to one bracketed condition. They threw a `TypeError`: the bracket's callback took the builder as an argument, but a where group passes it as `this`. A request such as `[{ Age gt 18 }, { Role in [admin, owner] }]` with op `or` answered with a server error and now returns the matching rows. Patch: the change only makes a request that always failed work; no query that ran before compiles differently.
