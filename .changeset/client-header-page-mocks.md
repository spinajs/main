---
"@spinajs/client": minor
---

The mock client answers a `@Paged()` list with the page a real call resolves to, and the generated MSW handlers answer it as the server does: the rows as the body, with `X-Total-Count` or `Link`. `client.msw.ts` exports `pageReply(page, param?)` for an override of such a route.
