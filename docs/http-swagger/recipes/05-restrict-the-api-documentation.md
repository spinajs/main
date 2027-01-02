# Restrict the API documentation

Keep `/docs/` and `/docs/swagger.json` for signed-in users, or let a rule of your own decide, such as a permission.

## When to use

- The API is internal, and its routes and schemas are not for everyone.
- Only staff, holders of a permission or callers from one network may read the docs.

## What you need

- Packages: `@spinajs/http-swagger`.
- For signed-in users: a package that sets the principal, `@spinajs/authn-http` or `@spinajs/authz-http`.
- For a permission: `@spinajs/authz-http` and an authorization model that grants it.

## Steps

Pick one of the three.

1. Signed-in users only. Anyone else gets `401`:

```ts
// config/app.ts
export default {
  http: { swagger: { access: 'authenticated' } },
};
```

2. A rule of your own. Write a policy, register it under `BasePolicy` and name its class in the configuration:

```ts sample
import { Injectable } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { BasePolicy } from '@spinajs/http';
import type { Request } from '@spinajs/http';

/** Admits callers from the office network. */
@Injectable(BasePolicy)
export class OfficeNetworkPolicy extends BasePolicy {
  public isEnabled(): boolean {
    return true;
  }

  public async execute(req: Request): Promise<void> {
    if (!req.storage.realIp?.startsWith('10.20.')) {
      throw new Forbidden('the docs are served on the office network only');
    }
  }
}
```

```ts
// config/app.ts
export default {
  http: { swagger: { access: { policy: 'OfficeNetworkPolicy' } } },
};
```

3. A permission. Extend `SlotAccessPolicy` of `@spinajs/authz-http` and name your class in the same way:

```ts sample
import { AuthzContributor } from '@spinajs/authz';
import { ACCESS_SLOT, SlotAccessContributor, SlotAccessPolicy } from '@spinajs/authz-http';
import type { SlotSettings } from '@spinajs/authz-http';
import { Injectable, Singleton } from '@spinajs/di';
import { BasePolicy } from '@spinajs/http';
import { Log, Logger } from '@spinajs/log';

const DOCS_SLOT = { policies: { swagger: ACCESS_SLOT }, permissions: { swagger: 'docs:read' }, domain: 'root' };

/** The API documentation needs `docs:read`: 401 without a signed-in user, 403 without the permission. */
@Injectable(BasePolicy)
export class DocsAccessPolicy extends SlotAccessPolicy {
  protected readonly module = 'docs';

  @Logger('Security')
  protected Log: Log;

  constructor() {
    super('swagger');
  }

  protected slotSettings(): SlotSettings {
    return { ...DOCS_SLOT, skipInDevelopment: false, isProduction: true };
  }
}

/** Has the boot of the root domain check that `docs:read` is declared. */
@Injectable(AuthzContributor)
@Singleton()
export class DocsAccessContributor extends SlotAccessContributor {
  protected readonly module = 'docs';

  protected slotSettings() {
    return DOCS_SLOT;
  }
}
```

```ts
// config/app.ts
export default {
  authz: { permissions: { 'docs:read': {} } },
  http: { swagger: { access: { policy: 'DocsAccessPolicy' } } },
};
```

Grant `docs:read` to the role that may read the docs.

4. Check it without a session:

```sh
curl -i localhost:3000/docs/swagger.json   # 401 with 'authenticated', 403 with OfficeNetworkPolicy
```

## How it works

- `SwaggerAccessPolicy` guards both docs routes. It reads `http.swagger.access` when the routes register.
- A value of the wrong shape, or a name that matches no registered policy, stops the boot.
- A named policy decides alone: a caller it admits need not be signed in. A caller who is not signed in still gets the document [without access details](../05-policies-and-access.md#who-sees-access-details).
- `/docs/ui` and `/docs/static` stay public. They hold the `swagger-ui-dist` files and the page script, nothing of your API.

Details: [Spec and UI endpoints](../01-spec-and-ui-endpoints.md#configuration), [Policies](../../http/13-policies.md) and [Slot access policies](../../authz-http/12-slot-access-policy.md).

## Pitfalls

- A browser sends cookies with the docs page, but no bearer token. With token-only authentication `/docs/` answers `401`; API clients still fetch `/docs/swagger.json` with their token.
- Import the module of the named policy before the controllers resolve, or its name matches nothing.
- `isEnabled()` of the named policy is not asked: its `execute()` decides on every request, so switching the policy off does not open the docs. For open docs in one environment, set `access: 'public'` there.

## See also

- [Serve Swagger UI for your HTTP API](01-serve-swagger-ui.md)
- [Document how callers authenticate](03-document-authentication.md)
