---
"@spinajs/orm": patch
---

A model with a `@JunctionTable()` property can be read by a plain query. `JunctionModelPropertyHydrator` hydrated the junction model from the row's junction data even when the row had none, so the read threw `TypeError: Cannot convert undefined or null to object`. The property is now left unset outside a many-to-many populate.
