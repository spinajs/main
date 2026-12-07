---
'@spinajs/orm': minor
---

A `ModelHook` can be registered for some models: `@Injectable(ModelHook, { when: (model: ModelHookTarget) => model === Invoice })`. The hook runner resolves `Array.ofType(ModelHook).for(model)` once per model of a write or a select, so a hook whose `when` rejects the model is neither built nor asked. `when` gets the concrete model class (`ModelHookTarget`). `appliesTo(model)` keeps working and is asked after `when`; a hook may have both. An application without a registered or declared hook still takes the fast path.
