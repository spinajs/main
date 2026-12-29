---
"@spinajs/util": major
---

The error and branch combinators are removed. An `async` function with plain statements does the same. Migration: `_catch`, `_catchFilter`, `_catchValue`, `_catchException`, `_fallback` and `_tapError` become `try` / `catch`, `_finally` becomes `finally`, `_either`, `_when` and `_unless` become `if`, `_or_else(d)` becomes `?? d`, and `_or_else(fn)`, where `fn` makes the default, becomes `?? (await fn())`, and `_to_array()(v)` becomes `toArray(v)`, which returns `[]` for `null` and `undefined`. Await the call inside `try` (`return await load()`), or `catch` does not see its rejection. Await an async condition too: `if (await isAllowed(user))`. A promise in an `if` is always true; `_either`, `_when` and `_unless` awaited the condition. `_either` without its third argument gave `null`, a plain `if` gives `undefined`. `_finally` and `_tapError` awaited their handler, so write `await` there as well.
