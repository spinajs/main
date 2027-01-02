---
"@spinajs/authn-http": patch
---

`AuthorizationBearerExtractor` reads the header with `parseBearer` of `@spinajs/http`, and `HttpSignatureExtractor` reads `authn.http.publicOrigin` without a cache of its own. No request is judged differently.
