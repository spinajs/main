---
"@spinajs/client": patch
---

The zod schema of a query, path, header or cookie argument (`<Name>Coerced`) no longer repeats the server's in-place conversions while it validates. Where a keyword reads a value that another schema converted (`{ not: { type: 'number' } }`, a `contains`, `dependencies` or `patternProperties` when it or a keyword next to it converts, a union of two object types, of `Filter | Filter[]` or with a list of mixed scalars), the generated schema now accepts any value at that node and `spinajs generate:client` prints `ZOD004` for it; the server still checks it. The parsed result holds such a value as it was sent, so a number stays text there although its type says number. Unions of scalars, lists of one scalar type and one object, and `allOf`, are checked as before. The diagnostic `ZOD005` is gone, and `@spinajs/client/formats` no longer exports `replayLocal`, `finiteReplay`, `finiteAfter` and `coerceIn`, nor the types `CoerceIn`, `ReplayPlan`, `ReplayStage` and `ReplayBack`.

Run `spinajs generate:client` with this update: a `client.zod.ts` generated before may import a removed name. With `--zod-unsupported error` the command can stop on a schema that passed before.
