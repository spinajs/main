---
"@spinajs/util": major
"create-spinajs": minor
---

Small helpers that Node or another helper replaces are removed. Migration:

- `groupBy(rows, f)` becomes `Map.groupBy(rows, f)`. TypeScript knows it with `"target": "ES2024"` or `"lib": ["ES2024"]` in `tsconfig.json`; new projects of `create-spinajs` now have that target.
- `tryGetHashSync(map, key, make)` becomes `getOrInsert(map, key, make)`.
- `await nextTick()` becomes `await setImmediate()` of `node:timers/promises`.
- `isFunction(v)` becomes `typeof v === 'function'`.
- `allMaybe(values)` becomes `await Promise.all(values)`, which is never synchronous.
- `reachable` and `describeValue` have no replacement: keep a copy of the function where you use it.
