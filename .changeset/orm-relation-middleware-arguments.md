---
"@spinajs/orm": major
---

The relation middlewares lose constructor arguments that nothing read. Migration: only code that creates or extends these classes itself changes; drop the third argument of `HasManyRelationMiddleware` (path) and the second and third of `VirtualRelationMiddleware` (callback and mapper), pass the relation descriptor to `HasManyToManyRelationMiddleware`, and drop the fourth argument of `BelongsToRelationResultTransformMiddleware.setDeep()`.
