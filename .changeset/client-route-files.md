---
"@spinajs/client": patch
---

`RouteDefinition.files` is removed: the runtime never read it, and `generate:client` does not write it. A file is sent as a part of an `in: 'multipart'` argument. Delete `files` from a hand-written route table.
