---
"@spinajs/asyncapi": patch
---

Two message types with the same name, for example from two packages, get a schema component each. Before, the second one was lost and its messages pointed at the first. The second component is named after the whole schema id, eg. `billing_Message`.
