# `@spinajs/authn-http`

The HTTP layer of SpinaJS authentication. It finds the caller of every request (session cookie, API token, JWT, key assertion or HTTP signature), guards routes with policies, and mounts the login, MFA, session, password, token, key, impersonation and credential admin routes.

## Usage

Import the package in the app entry, before anything resolves `Controllers` or `HttpServer`. A guarded route then needs a policy and, for the caller, a route argument:

```ts
import { Authenticated, Identity } from '@spinajs/authn-http';
import type { AuthnIdentity } from '@spinajs/authn-http';
import { BaseController, BasePath, Get, Ok, Policy } from '@spinajs/http';

@BasePath('profile')
@Policy(Authenticated)
export class ProfileController extends BaseController {
  @Get('/')
  public async me(@Identity() who: AuthnIdentity) {
    return new Ok({ id: who.identity.id, method: who.facts.method, assurance: who.facts.assurance });
  }
}
```

The route answers 401 to an anonymous caller and to a session still waiting for its second factor.

## Documentation

- [Package overview](../../docs/authn-http/README.md)
- [Route groups: every route the package mounts](../../docs/authn-http/07-route-groups.md)
- [Policies](../../docs/authn-http/05-policies.md)
- [Recipes](../../docs/authn-http/recipes/README.md)
