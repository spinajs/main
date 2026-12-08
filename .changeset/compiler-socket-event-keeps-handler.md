---
"@spinajs/compiler": patch
---

A socket controller's events keep their `handler` in the manifest fragment, also on a controller that inherits nothing. A subclass in another package then matches its redeclared events to the base by method, as `@spinajs/http-socket` does, instead of by event name: a base guard is no longer recorded on a new handler that took the base event's name, nor dropped from the renamed handler that keeps it at run time. Fragments of packages with socket events change, and so does their hash; rebuild a dependency to get the method match.
