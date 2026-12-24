---
"@spinajs/orm": patch
---

`query.populate()` of a has-many relation creates the classes of the related model's `@DiscriminationMap` for the related rows. It applied the map to the queried rows instead, so an owner with a column of the same name could come back as a class of the related model.
