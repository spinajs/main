---
'@spinajs/orm': minor
---

A `ModelHook` can be registered for some models: `@Injectable(ModelHook, { when: (model: ModelHookTarget) => model === Invoice })`. The hook runner resolves `Array.ofType(ModelHook).for(model)` once per model of a write or a select, so a hook whose `when` rejects the model is neither built nor asked. `when` gets the concrete model class (`ModelHookTarget`). `appliesTo(model)` keeps working and is asked after `when`; a hook may have both. A hook attached to a model with `@ModelHooks()` now runs for that model also when its registration's `appliesTo` rejects the model (before, the registration's answer hid the attachment). A hook registered through a factory or marked `@NewInstance()` now runs, built again for each model of a call; the plain list built such hooks and left them out. An application without a registered, value-bound or declared hook still takes the fast path.
