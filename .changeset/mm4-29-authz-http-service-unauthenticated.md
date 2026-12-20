---
"@spinajs/authz-http": minor
---

From the 3.x merge-up (#911): `authz.http.services[].authenticated: false` yields an unauthenticated service principal that keeps its permissions but fails `IsAuthenticated` and `@Access` without `@AllowAnonymous`. The exported `ServicePrincipalConfig` gains the `authenticated` field. `SlotAccessPolicy` gains the protected hook `admitsUnauthenticated(req)` (default `false`): a subclass that returns `true` lets that unauthenticated principal reach the permission check of an `'AccessPolicy'` slot instead of answering 401.
