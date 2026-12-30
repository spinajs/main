---
"@spinajs/cache-http": minor
---

The key of a stored reply comes from the service `ResponseCacheKeys`. Each container has its own, with the `IdempotencyScopePart`s, `ResponseCacheKeyPart`s and data transformers registered in it and its ancestors. A transformer that shapes replies per principal is now found also when a child container registers transformers of its own; a request that asks for it runs uncached.

A key holds the same facts as before in another encoding, so replies kept by an earlier build are computed once more.

**Breaking** for code written against an earlier build of `@spinajs/cache-http`: `responseCacheKey()`, `responsePrincipal()`, `keyPartsOf()` and `principalIn()` are gone.

```ts
// before
const key = responseCacheKey(route, req, storage, scopeParts, keyParts);
// after: { key }, or { uncached } with the reason why the request has no key
const answer = await container.resolve(ResponseCacheKeys).keyOf(route, req, storage);
```
