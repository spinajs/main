---
"@spinajs/manifest": patch
---

An event redeclared with `@OnEvent()` keeps the base handler's `access` and `policies` in the merged socket controller, as `@spinajs/http-socket` does. Events are matched by method where the base entry records the event's `handler` (a base in the same package, or a `socketControllerBases` entry), so there an unnamed redeclaration that renames a base event no longer leaves the base name listed. A base entry without it (an older fragment, or a dependency's served controller) is matched by event name.
