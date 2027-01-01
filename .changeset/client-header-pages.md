---
"@spinajs/client": minor
---

A list marked `@Paged()`, which answers an array with its paging data in headers, resolves to `{ items, total }`, or to `{ items, next }` for a cursor list, in a generated client. The infinite hooks page through it as through a `Page<T>` reply. `parseReply` gets the array the server sent.
