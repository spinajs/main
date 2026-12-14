---
"@spinajs/authz-orm": minor
---

`@spinajs/authz-orm`: `registerParentSource(source)` adds the parents a function derives from a model class to its resource entry, whenever the entry is built; a clash with a declared `@Parent` of another type on the same column fails, naming the model. `typesAbove(type, { required: true })` follows NOT NULL parents only. The subpath `@spinajs/authz-orm/entries` exports the registry's reads without registering the adapter, its migration, middleware and observers.
