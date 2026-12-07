---
'@spinajs/orm': major
---

`ModelBase.fill()` fills a model from application data through the new `ModelInputHydrator` services and takes only the model's columns and relations. The constructor, `create()`, `getOrCreate()`, `getOrNew()` and `update(data)` use it. `hydrate()` is for database rows and is unchanged.
