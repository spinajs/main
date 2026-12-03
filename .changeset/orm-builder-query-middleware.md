---
"@spinajs/orm": minor
---

`builder.attachMiddleware(middleware)` attaches a `QueryMiddleware` to one builder: it runs with the registered ones, in `order`, for that builder and its clones, and for the probe `paginate()` runs to judge a refused cursor. Its `afterQueryCreation` is not called. `builder.removeMiddleware(middleware)` takes an attached one off, by instance or by class, and refuses one that is registered for every builder (`InvalidOperation`). `builder.checkMiddleware(middleware)` answers whether the builder's list holds it. `builder.QueryMiddlewares` reads the list. While a builder runs its `beforeQueryExecution` hooks its list cannot change: `attachMiddleware()` and `removeMiddleware()` then throw `InvalidOperation` (one attached there would get `afterQueryExecution` without `beforeQueryExecution`). `IBuilder` gains the four members.
