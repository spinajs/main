---
"@spinajs/compiler": patch
---

A nullable promise (`Promise<T> | null`, `AsyncOk<T> | undefined`) is described as `T | null` or `T | undefined` instead of a bare `Promise` with no schema, so a route that returns one documents its payload.
