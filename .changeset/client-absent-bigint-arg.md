---
"@spinajs/client": minor
---

`routeSchemas` accepts an absent `bigint` route argument, as the server now does: a missing value, `null` or an empty text, as for a `number` argument. `isBigIntArgument` answers `true` for them, and the emitted schema is `z.custom(isBigIntArgument).optional()`. A value `BigInt()` cannot read is still refused.
