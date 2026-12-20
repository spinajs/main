# Customize a package without forking it

Change what a SpinaJS package does from your application: one route of its controller, one of its services, or the model class it queries. You subclass the package's class, change only what you need, and register the subclass in DI in place of the original. Package updates keep flowing in, because the package's code stays untouched and your subclass inherits everything you did not redeclare.

## When to use

- One route of a package controller must answer differently: another response, an extra field, another guard, another path.
- A package service is almost right: one method needs your rule, the rest stays.
- A package model needs your columns, scopes or ORM hooks, and the package reads it through a model token.
- You would otherwise copy the package into your repository to change a few lines.

## What you need

- Packages: `@spinajs/di`, `@spinajs/http`, and the package you customize (the examples use `@spinajs/users` and `@spinajs/tenancy-orm`)
- The app entry file, where overrides run after the packages are imported and before anything resolves.

## Steps

1. **Try configuration first.** Many packages read paths, limits and switches from configuration, and a key needs no code. A controller declared with `@BasePath({ config, default })` moves with one key, for example the authz admin routes:

```json
{
  "authz": { "http": { "admin": { "basePath": "internal/authz" } } }
}
```

2. **Override one route of a package controller.** Subclass the controller, redeclare the route you change, add the routes you need, and register the subclass as the original. Only the subclass mounts; every route you did not redeclare, its base path, policies and middlewares come from the parent.

```ts sample
import { DI } from '@spinajs/di';
import { BaseController, BasePath, Get, Ok, Param } from '@spinajs/http';

// Shipped by a package.
@BasePath('profiles')
export class ProfilesController extends BaseController {
  @Get(':id')
  public get(@Param() id: number) {
    return new Ok({ id, name: 'from package' });
  }

  @Get('/')
  public list() {
    return new Ok([]);
  }
}

// In your app: GET /profiles/:id changed, GET /profiles/me/settings added, GET /profiles inherited.
export class AppProfilesController extends ProfilesController {
  @Get(':id')
  public get(@Param() id: number) {
    return new Ok({ id, name: 'from app', avatar: `/avatars/${id}.png` });
  }

  @Get('me/settings')
  public settings() {
    return new Ok({ theme: 'dark' });
  }
}

// Top level of a module, before DI.resolve(Controllers).
DI.register(AppProfilesController).as(ProfilesController);
```

To move the whole controller instead, give the subclass its own `@BasePath('internal/profiles')` and register it the same way.

3. **Extend a package service.** Subclass the implementation the package registers, override the method you change, call `super` for the rest, and register the subclass under the same key the package uses (its base class or token, listed in the package's "Services and extension points" table).

```ts sample
import { DI, Injectable } from '@spinajs/di';

// Shipped by a package.
export abstract class InvoiceNumbering {
  public abstract next(year: number, sequence: number): string;
}

@Injectable(InvoiceNumbering)
export class DefaultInvoiceNumbering extends InvoiceNumbering {
  public next(year: number, sequence: number): string {
    return `${year}/${sequence}`;
  }
}

// In your app: the package's format with your prefix.
export class AcmeInvoiceNumbering extends DefaultInvoiceNumbering {
  public next(year: number, sequence: number): string {
    return `ACME-${super.next(year, sequence)}`;
  }
}

// After the package is imported, before anything resolves InvoiceNumbering.
DI.register(AcmeInvoiceNumbering).as(InvoiceNumbering);
```

4. **Replace a package model where the package allows it.** A package that lets you change its model reads the class through a DI token instead of naming it. Two packages do today:

| Package | Token | Default | Register your subclass | Details |
| --- | --- | --- | --- | --- |
| `@spinajs/users` | `RBAC_USER_MODEL`, read by `userModel()` | `User` | `DI.register(AppUser).asValue(RBAC_USER_MODEL, true)` before the first user lookup | [Custom user model](../users/02-custom-user-model.md) |
| `@spinajs/tenancy-orm` | `TENANT_MODEL` | `TenantModel` | `DI.register(() => AppTenant).asToken(TENANT_MODEL)` before the `Orm` resolves | [Extending the tenant model](../tenancy-orm/01-tenant-table.md#extending-the-tenant-model) |

The subclass maps the same table, so it needs its own `@Connection` and `@Model` and a migration for every column it adds:

```ts sample
import { DI } from '@spinajs/di';
import { Connection, Migration, Model, OrmDriver, OrmMigration } from '@spinajs/orm';
import { RBAC_USER_MODEL, User, getUser } from '@spinajs/users';

@Connection('default')
@Model('users')
export class AppUser extends User {
  public Department: string;
}

@Migration('default')
export class AppUserDepartment_2026_12_19_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable('users', (table) => {
      table.string('Department', 64);
    });
  }

  public async down(): Promise<void> {}
}

DI.register(AppUser).asValue(RBAC_USER_MODEL, true);

export async function departmentOf(uuid: string): Promise<string> {
  // getUser() queries userModel(), so the row comes back as AppUser
  const user = (await getUser(uuid)) as AppUser;
  return user.Department;
}
```

A model with no token is fixed by its package. Extend it through the package's services, or ask for a token.

## How it works

- `DI.register(Sub).as(Base)` makes `DI.resolve(Base)` return `Sub`: the last registration before the first resolve wins, and a singleton already built stays. See [Registering services](../di/01-registering-services.md#replacing-a-registered-service).
- For a controller the key is the original controller class, so the `Controllers` loader creates the subclass in its place and logs `Controller ProfilesController overridden by AppProfilesController` at `info`. The subclass gets its own copy of the parent's route descriptor, so a route it redeclares changes only the subclass. See [Overriding a package controller](../http/02-controllers-and-routing.md#overriding-a-package-controller).
- A subclass that is not registered as the original mounts next to it: the loader warns, and Express route order decides which one answers a shared path.
- `userModel()` reads the class from DI on every call, and the tenancy registry, lifecycle and settings services query the class registered under `TENANT_MODEL`, so the package's queries build from your subclass, with its scopes and hooks.

## Variations

- **Override for one tenant only.** Register the subclass in the tenant's child container instead of the root: `child.register(AcmeInvoiceNumbering).as(InvoiceNumbering)`. See [Child containers](../di/05-child-containers.md).
- **Change a policy.** Subclass a shipped policy, for example `Authenticated` of `@spinajs/authn-http`, and register it with `DI.register(MyAuthenticated).as(Authenticated)` before `Controllers` resolves. See [Policies](../authn-http/05-policies.md).
- **A service the package resolves as a list.** A package that resolves `Array.ofType(Base)` gets every registered implementation, yours added to the package's. Check its "Services and extension points" table: replace the list element by its own class (`DI.register(Mine).as(TheirImplementation)`), or remove theirs with `DI.unregister(TheirImplementation)`.
- **Mount a controller on a condition.** `@MountWhen` on your subclass decides whether it mounts at all. See [Controller discovery](../http/03-controller-discovery.md#mounting-on-a-condition-mountwhen).
- **Add query scopes to a replaced model.** Extend the package's scope class and redeclare every inherited scope you call. See [Add query scopes](../users/02-custom-user-model.md#add-query-scopes).

## Pitfalls

- **Register at module top level.** The manifest treats a `DI.register` inside `bootstrap()`, a function, a loop or a `try` as conditional and keeps both controllers: `generate:openapi` fails with `duplicate operation` and `spinajs doctor` reports HTTP001.
- **Register before the first resolve.** An override registered after a singleton was built changes nothing for the objects that already hold the old one.
- **Subclass without registration.** Both controllers mount and both answer; the warning in the log is the only sign.
- **A replaced model needs its own decorators.** Without `@Connection` and `@Model` on the subclass the ORM never registers it, and its descriptor lacks the table columns.
- **The two model tokens register differently.** `RBAC_USER_MODEL` takes a value (`asValue(AppUser, true)`), `TENANT_MODEL` a factory (`asToken`). Copy the call from the table above.

## See also

- [Registering services](../di/01-registering-services.md)
- [Controllers and routing](../http/02-controllers-and-routing.md)
- [Controller discovery](../http/03-controller-discovery.md)
- [Custom user model](../users/02-custom-user-model.md)
- [Extending the tenant model](../tenancy-orm/01-tenant-table.md#extending-the-tenant-model)
