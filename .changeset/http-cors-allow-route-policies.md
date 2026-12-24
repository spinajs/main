---
"@spinajs/http": patch
---

`http.cors.allowRoutePolicies` has no default in code any more. Nothing changes for an app: unset still means that `@Cors` is honoured.
