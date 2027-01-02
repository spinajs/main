---
"@spinajs/authn-testing": major
---

The behaviour rule A38 (facets `A38/local`, `A38/token` and `A38/keys`) and the port `flowHooks` with its type `FlowHooksPort` are removed: each facet had one implementation, and its package has the same tests. To test a hook of your own, register it in a container with the service and use `RecordingActionHook`, `refusingHook` and `mutatingHook` of `@spinajs/hooks/testing`.
