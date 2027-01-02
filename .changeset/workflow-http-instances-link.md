---
"@spinajs/workflow-http": major
---

Breaking: `GET /workflow/instances` answers a plain array of instances, no longer `{ items, next }`. The next page is the target of the `Link` header with `rel="next"`. A full page has it and a shorter one does not, so an exactly full last page is followed by an empty one.

Migration, with `fetch`:

- before: `const { items, next } = await res.json()`, then `?after=<next>` until `next` is `null`
- after: `const items = await res.json()`, then the `rel="next"` address of `res.headers.get('Link')` until there is none. The address is a path without a host: resolve it against the one you called, `new URL(target, res.url)`

`after` is still the id of the last instance of the page before. A page on another origin reads `Link` only when CORS exposes it (`http.cors.exposedHeaders`).
