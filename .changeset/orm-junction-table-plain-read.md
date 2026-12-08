---
"@spinajs/orm": patch
---

A model with a `@JunctionTable()` property can be read by a plain query. `JunctionModelPropertyHydrator` hydrated the junction model from the row's junction data even when the row had none, so the read threw `TypeError: Cannot convert undefined or null to object`. The property is now left unset outside an eager many-to-many populate (`query.populate('Tags')`); a lazy `post.Tags.populate()` keeps the junction row on the list (`post.Tags.junction(tag)`).
