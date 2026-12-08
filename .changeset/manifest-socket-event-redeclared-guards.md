---
"@spinajs/manifest": patch
---

An event redeclared with `@OnEvent()` keeps the base handler's `access` and `policies` in the merged socket controller, as `@spinajs/http-socket` does. Events are matched by method, so an unnamed redeclaration that renames a base event no longer leaves the base name listed.
