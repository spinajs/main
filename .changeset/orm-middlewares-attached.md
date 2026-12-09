---
'@spinajs/orm': major
---

The ORM's relation, discrimination and boolean-column middlewares are attached with `attachMiddleware()` and implement only the hooks they use: `HasManyRelationMiddleware`, `BelongsToRelationRecursiveMiddleware`, `QueryRelationMiddleware`, `VirtualRelationMiddleware`, `HasManyToManyRelationMiddleware`, `BelongsToPopulateDataMiddleware`, `BelongsToRelationResultTransformMiddleware` and `DiscriminationMapMiddleware` no longer have their no-op `afterQuery`, `modelCreation` or `afterHydration` methods. The write capture and the slow-query middleware no longer define a no-op `afterQueryCreation`.
