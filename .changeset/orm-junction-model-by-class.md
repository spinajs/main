---
"@spinajs/orm": major
---

The eager `populate()` of a many-to-many relation takes the junction model by the class given to `@HasManyToMany`, as `save()` and the lazy `populate()` do. It looked a model of the same name up in the `Orm`. The error for a junction model that is not registered names the model and the relation.

Migration: only a subclass of `ManyToManyRelation` with a constructor of its own changes. The `Orm` parameter is gone.

- Before: `constructor(container, orm, query, description, parent) { super(container, orm, query, description, parent); }`
- After: `constructor(container, query, description, parent) { super(container, query, description, parent); }`
