---
"@spinajs/msgraph": minor
---

`GraphClient` with retries by method (429 for every method, 503 and 504 only for `GET`, `PUT` and `DELETE`), one retry with a fresh token on 401, the size cap and next links bound to their collection; the token sources `DelegatedGraphTokenSource` and `ClientSecretGraphTokenSource`; the `MsGraph` entry point; `FakeGraphTokenSource` in `@spinajs/msgraph/testing`.
