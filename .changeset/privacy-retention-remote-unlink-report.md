---
"@spinajs/privacy": patch
---

Retention reports a reference on another connection that it set to `NULL` for a row refreshed during the run: the model fails with the keys of those rows, so the references can be restored by hand, while its other rows stay deleted.
