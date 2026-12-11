---
"@spinajs/client": minor
---

`routeSchemas` refuses an absent (`undefined`, `null` or `''`) number, string, bigint or boolean argument whose decorator declares `{ required: true }`, as the server answers 400 for it. Before, the generated schema accepted it (number and string were `optional()`, string also `nullable()`, and a boolean read it as `false`). An argument without the option is unchanged, also when its TypeScript parameter is not optional, because the server checks only the decorator option. New exports from the coerce formats: `requiredArgument()`, `requiredBooleanArgument()` and `isRequiredBigIntArgument()`.
