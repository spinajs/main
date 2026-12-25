---
"@spinajs/client": patch
---

`RouteDefinition` has one way to describe the arguments of a route: `args`. The slots `params`, `query` and `body` are removed. A hand-written route table that uses `params`, `query` or `body: 'json'` becomes `args: [{ in: 'path', shape: 'whole' }, { in: 'query', shape: 'whole' }, { in: 'body', shape: 'whole' }]`, and its calls stay the same. Generated files are not affected.

For `body: 'multipart'` name each form part instead: `args: [{ in: 'multipart', name: 'file', shape: 'value' }, { in: 'multipart', name: 'title', shape: 'value' }]`. The call changes with it, from `avatar({ file, title })` to `avatar(file, title)`. The old call is not refused: it sends the whole object as JSON in the first part.

TypeScript reports the old slots only in a table typed as `ClientDefinition`. In a table written `as const`, and in plain JavaScript, nothing reports them: a route with a `{name}` placeholder throws `Missing path parameter`, and any other request leaves without its query and body. Search your route tables for the three names.
