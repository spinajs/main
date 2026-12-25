---
"@spinajs/di": patch
---

`@Autoinject` on a property with a symbol key sets that property. Before, the service was written to a string key such as `Symbol(store)` and the property stayed `undefined`.
