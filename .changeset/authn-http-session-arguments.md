---
"@spinajs/authn-http": minor
---

New route arguments: `@ActiveSession()`, `@PendingSession()` and `@CurrentSession()` give the session of the request or refuse it, `@AuthnPrincipal()` gives the authenticated principal or answers 401.

```ts
@Get('devices')
@Policy(Authenticated)
public async devices(@ActiveSession() session: Session) {
  return new Ok(await this.service.list(session.identity));
}
```

The package's own routes use them. Status and `error` code of every route stay; the `detail` text of a 401 from `POST /auth/logout` and of a 403 from `POST /auth/impersonate` without an active session is now the one of the other routes.
