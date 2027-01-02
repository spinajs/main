---
"@spinajs/authn": major
"@spinajs/authn-token": major
"@spinajs/authn-testing": minor
"@spinajs/tenancy": major
---

`touch`, `revokeById`, `revokeTenant` and `deleteExpired` are abstract methods of `TokenService`. Until now `TokenStrategy`, the commands `authn:token-delete` and `authn:token-delete-expired` and the deletion of a tenant looked for them by name on the registered service, so a renamed or missing method compiled and was found only at run time. `DbTokenService` already has all four.

A `TokenService` of your own that does not extend `DbTokenService` must add them:

- `touch(id, ctx, intervalSeconds)` stamps the last use, at most once per interval. Until now a service without it was allowed and kept no stamps; now it must store them, and `list` returns them as `lastUsedAt` and `lastUsedIp`.
- `revokeById(id, ctx, { actor }?)` revokes a token whoever owns it.
- `revokeTenant(tenant, ctx, { actor }?)` revokes the tokens bound to a tenant. Reject when your tokens are not bound to one, so that the deletion of a tenant stops.
- `deleteExpired(now)` deletes expired and revoked tokens and returns the count.

Removed from `@spinajs/authn-token`: the interface `TokenUseRecorder`; `touch` is in `TokenService`.
