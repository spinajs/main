---
'@spinajs/orm': major
---

`QueryMiddleware` is the one middleware type: every hook is optional, the result hooks `afterQuery`, `modelCreation` and `afterHydration` included, and registered and attached middlewares share one list ordered by `order`. `IBuilderMiddleware` and `builder.middleware()` are removed: use `IQueryMiddleware` and `attachMiddleware()`. `builder.Middlewares` lists the attached middlewares.
