---
"@spinajs/client": patch
---

In `client.zod.ts`, a `contains` in the schema of `items`, `additionalItems`, `additionalProperties` or `patternProperties` (a list of lists where each inner list must contain something) is not checked any more: that item or value accepts anything, and `spinajs generate:client` prints `ZOD003`. The server answers an empty array there with the result of the item before it, which the generated schema copied with extra checks on every such list. The server still checks the value. With `--zod-unsupported error` such a schema stops the generation. A `contains` anywhere else is checked as before.
