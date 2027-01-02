# `@spinajs/users-http`

HTTP API for user accounts: the signed-in user's own record and metadata, and an administrative API for listing, creating, editing, disabling and banning users and ending their sessions. Every route sits on `@Access(...)` from `@spinajs/authz-http`, and every service it calls is a DI registration you can replace.

It does **not** log users in, set passwords or run two-factor: those routes live in `@spinajs/authn-http`. It does **not** store users either: models, actions (`create`, `ban`, `deactivate`, ...) and roles come from `@spinajs/users`.

## Install

```sh
npm install @spinajs/users-http
```

Installing is enough. The package's config fragment adds its controller directories to `system.dirs.controllers`, so the file scan of `@spinajs/http` mounts the routes; importing a controller file registers the services it uses. See [Setup and access](01-setup-and-access.md).

## Features

| Feature | What it does |
| --- | --- |
| [Setup and access](01-setup-and-access.md) | The shipped config fragment, the `users:*`, `user:read` and `user.metadata:*` permissions, how a route decides a conditional grant, and every config key the package reads |
| [Current user argument](02-current-user.md) | `@CurrentUser()` / `CurrentUserArg`: the signed-in user's row in any controller action; replace or extend it. `@UserActor()`: the principal of that user, as the actor of an admin command |
| [Own account routes](03-own-account.md) | `UserController`: `GET /user`, and the roles and profiles a new API token may carry |
| [User metadata routes](04-user-metadata-routes.md) | `UserMetadataController`: CRUD of key-value metadata, own (`/user/metadata`) and of another user (`/user/:uuid/metadata`), reserved keys hidden |
| [Metadata service](05-metadata-service.md) | `UserMetadataService` and `MetadataScope`: reuse them in your own routes, subclass or replace them |
| [User administration](06-user-administration.md) | `Users`: list, filter and sort accounts, read one, create (invite), make an invitation link, update login, email and roles, delete and restore; the caller's own new email waits for confirmation |
| [Account lifecycle and sessions](07-lifecycle-and-sessions.md) | `Security`: activate, deactivate, ban, unban, list and end a user's sessions, with fresh authentication and the credential admin rule |
| [Account guard](08-account-guard.md) | `AccountDisableHook` on `users.deactivate`, `users.ban`, `users.delete`, `AccountGuard` for the role replacement, `AccountStanding`: self lockout and last privileged account rules; extend or replace them |
| [Admin profile route](09-admin-profile.md) | `Profile`: `GET /users/profile/:login` through the config-selected `UserProfileProvider` |
| [Controller overrides](10-controller-overrides.md) | Replace or extend any shipped controller by subclassing it and registering the subclass in DI |
| [Host services](11-host-services.md) | The services of other packages this one resolves (credential admin rule, account status source, session issuer, token services, ...), and what happens when one is missing |
| [Rate limits](12-rate-limits.md) | The shipped `@RateLimit` of account creation, lifecycle, list and metadata writes, and their `users.http.rateLimit.*` keys |
| [Recipes](recipes/README.md) | Task-first guides: an admin user screen, self-service account changes, admin roles with limited fields |

## Quick start

A route of your own that answers with the signed-in user's display name, behind the `user:read` permission users' `user` role holds on its own record:

```ts sample
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { Access } from '@spinajs/authz-http';
import type { User } from '@spinajs/users';
import { CurrentUser } from '@spinajs/users-http';

@BasePath('me')
export class MeController extends BaseController {
  /** GET /me/greeting: 401 without a signed-in user, 403 for a service principal. */
  @Get('greeting')
  @Access('user:read')
  public greeting(@CurrentUser() user: User) {
    const niceName = user.Metadata['user:niceName'] ?? user.Login;
    return new Ok({ text: `Hello, ${niceName}` });
  }
}
```

Grant the admin routes with ordinary role grants:

```js
authz: {
  rbac: {
    roles: {
      'user-admin': { grants: ['users:read', 'users:create', 'users:update', 'users:delete', 'users:credentials'] },
    },
  },
}
```

## Related packages

- [`@spinajs/users`](../users/README.md): the `User` model, its metadata, account actions, the shipped `user` and `admin.users` roles, `UserProfileProvider`, `AuthzCredentialAdminRule` and `UserAccountStatusSource`.
- [`@spinajs/authz`](../authz/README.md): `AuthzService`, `AuthzAdmin` and the decisions every route here asks for.
- [`@spinajs/authn`](../authn/README.md): the `authn.admin.credentials` action these routes run, and the `SessionIssuer`, `TokenService` and `RoleSource` contracts they resolve.
- `@spinajs/authn-http`: fresh authentication (`@FreshCredentials()`, `FreshAuthentication`), the session-only caller policies, and the credential routes this package does not serve.
- `@spinajs/authz-http`: `@Access`, `@CurrentPrincipal` and the principal middleware.
- `@spinajs/authz-rbac`: `AccountStatusSource`, `AssignmentStore`, `RoleStore`, `guardSwitches` and the token role rules.
- [`@spinajs/http`](../http/README.md): controllers, route arguments and the controller scan that mounts this package.
- [`@spinajs/orm-http`](../orm-http/README.md): `@Filter`, `PaginationDTO`, `@Sort` on the admin user and metadata lists, `@Include` on the admin user routes.
- [`@spinajs/di`](../di/README.md): every service here is replaced with `DI.register(Mine).as(Base)`.
