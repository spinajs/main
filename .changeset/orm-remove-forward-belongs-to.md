---
"@spinajs/orm": major
"@spinajs/compiler": major
"@spinajs/tenancy-orm": patch
---

`@ForwardBelongsTo`, `forwardRef` and `IForwardReference` are removed: `@BelongsTo` takes the name of the target class, which works for a class that is declared later too.

Migration: `@ForwardBelongsTo(forwardRef(() => User), 'user_id')` becomes `@BelongsTo('User', 'user_id')`. The other arguments stay the same. The manifest then records the kind `belongsTo`; a manifest built earlier with `forwardBelongsTo` still loads.
