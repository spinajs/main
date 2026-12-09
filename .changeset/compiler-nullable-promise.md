---
"@spinajs/compiler": patch
---

A nullable promise (`Promise<T> | null`, `AsyncOk<T> | undefined`) is described as `T | null` or `T | undefined` instead of a bare `Promise` with no schema, so a route that returns one documents its payload. A route returning `Promise<Page<T>> | undefined` is now marked as paginated, like `Promise<Page<T> | undefined>`.
