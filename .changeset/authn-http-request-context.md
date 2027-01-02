---
"@spinajs/authn-http": minor
---

New route argument `@RequestContext(purpose)`: the `AuthnContext` that the services of `@spinajs/authn` take, with the client ip of the trusted proxy chain, the user agent, the time and the handle of the caller's session. `{ session: false }` leaves the handle out, for a public route.

```ts
@Post('devices')
@Policy(Authenticated)
public async add(@Body({ required: true }) body: DeviceBody, @RequestContext('request') ctx: AuthnContext) {
  return new Ok(await this.service.add(body, ctx));
}
```

The package's own routes use it.
