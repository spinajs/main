---
"@spinajs/authn-testing": major
---

The behaviour rule A37 (facets `A37/core` and `A37/flow`), the port `hooks` with its type `HooksPort`, and `KitActionHooks` are removed: the rule checked the actions of `@spinajs/authn` alone, which has the same tests. To test a hook of your own, register it in a container with the service and use `RecordingActionHook`, `refusingHook` and `mutatingHook` of `@spinajs/hooks/testing`.
