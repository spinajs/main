---
"@spinajs/orm": patch
---

`CloneTableQueryBuilder.deepClone()` returns the builder synchronously, as `shallowClone()` does. It was `async` and resolved to the builder, which is awaitable, so the returned promise started the clone on its own: a `deepClone()` inside a `schema().cloneTable()` callback ran the statement without any `await` (an unawaited failure became an unhandled rejection). The clone now runs only when the builder or the `cloneTable()` result is awaited; `await builder.deepClone(...)` still executes it.
