---
"@spinajs/http-socket": patch
---

A reply that is filtered by read access is refused with `AuthzConfigError` when `authz.fields.neverRead` is not set, which happens with a configuration class that skips the schema check. Without the list the reply would keep the fields it has to remove.
