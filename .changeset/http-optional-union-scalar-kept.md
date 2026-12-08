---
"@spinajs/http": patch
---

A route argument typed `string | undefined` (also `number | undefined`, `boolean | undefined`) is read as its scalar again when its schema names one. With `strictNullChecks` TypeScript records such a union as `Object`, so the value was parsed as JSON: header `Last-Event-ID: 101` reached the action as the number `101` (or failed a `type: 'string'` schema), and `?q=hello` answered 400 "invalid JSON". The schema is the explicit one (`route.Schema`, the decorator's), or with a manifest the derived one when its `type` is `string`, `number`, `integer` or `boolean`. An argument with neither is read as before. `DerivedArgCheck` gains an optional `scalar` property.
