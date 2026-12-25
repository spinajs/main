---
"@spinajs/asyncapi": patch
---

A socket command that filters fields (`@SocketAccess(..., { fields })`) and returns a union, such as `Promise<Note | null>`, now has the properties of every member optional and marked with `x-spina-fields` in the document. They were copied as required and unmarked, so a consumer could treat a field that the server removes as always present.
