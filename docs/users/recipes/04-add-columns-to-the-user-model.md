# Add columns and query scopes to the user model

Subclass `User`, add your columns and query scopes, and register the subclass as the user model. Every users lookup (`getUser()`, the principal factory, the authz adapter) then returns your class, so `principal.identity` and `@CurrentUser()` carry your fields.

## When to use

- Every user has a value you sort, filter or join on: a department, a cost centre, a tenant.
- You need query scopes of your own on users (`inDepartment('sales')`).
- You want ORM hooks or decorators on the user model, for example `@AccessResource('users')` of `@spinajs/authz-orm`.

For occasional per-user values, [metadata](03-store-your-own-data-on-a-user.md) needs no migration.

## What you need

- Packages: `@spinajs/users`, `@spinajs/orm`
- A migration that adds the columns to the `users` table on the `default` connection.

## Steps

1. Add the column with a migration.
2. Subclass `User` with its own `@Connection('default')` and `@Model('users')`; without them the ORM does not register the subclass.
3. For scopes, extend `UserQueryScopes`. The ORM binds only the methods declared on the scope class itself, so redeclare every inherited scope you call, plus `whereAnything` and `whereUuid`, which users calls on your model.
4. Register the class: `DI.register(AppUser).asValue(RBAC_USER_MODEL, true)`. The `true` replaces the default.
5. Write the column with `updateUser()`, which runs the `users.update` hooks and emits `UserChanged`.

```ts sample
import { DI } from '@spinajs/di';
import { Connection, Migration, Model, OrmDriver, OrmMigration } from '@spinajs/orm';
import type { ISelectQueryBuilder } from '@spinajs/orm';
import { RBAC_USER_MODEL, User, UserQueryScopes, getUser, updateUser } from '@spinajs/users';

@Migration('default')
export class AppUserDepartment_2026_12_01_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable('users', (table) => {
      table.string('Department', 64);
    });
  }

  public async down(): Promise<void> {}
}

export class AppUserQueryScopes extends UserQueryScopes {
  // Inherited scopes are not bound to the builder: redeclare the ones in use.
  public whereAnything(this: ISelectQueryBuilder<User[] | User> & UserQueryScopes, identifier: string | number) {
    return super.whereAnything(identifier);
  }

  public whereUuid(this: ISelectQueryBuilder<User[]> & UserQueryScopes, uuid: string) {
    return super.whereUuid(uuid);
  }

  public isActiveUser(this: ISelectQueryBuilder<User[]> & UserQueryScopes) {
    return super.isActiveUser();
  }

  public inDepartment(this: ISelectQueryBuilder<User[]> & AppUserQueryScopes, department: string) {
    return this.where('Department', department);
  }
}

@Connection('default')
@Model('users')
export class AppUser extends User {
  public static readonly _queryScopes: AppUserQueryScopes = new AppUserQueryScopes();

  public Department: string;
}

DI.register(AppUser).asValue(RBAC_USER_MODEL, true);

export async function moveToDepartment(uuid: string, department: string): Promise<void> {
  const user = await getUser(uuid);
  const patch: Partial<AppUser> = { Department: department };
  await updateUser(user, patch);
}

export async function activeMembersOf(department: string): Promise<string[]> {
  // Your own scope first: the inherited ones return the base builder type.
  const users = (await AppUser.query().inDepartment(department).isActiveUser()) as AppUser[];
  return users.map((u) => u.Login);
}

export async function departmentOf(uuid: string): Promise<string> {
  // getUser() queries userModel(), so the row comes back as AppUser.
  return ((await getUser(uuid)) as AppUser).Department;
}
```

## How it works

1. `RbacBootstrapper` stores `User` under `RBAC_USER_MODEL` only when nothing is there yet, so your registration wins whatever the order.
2. `userModel()` returns the registered class. `getUser()`, `getUsersByRole()`, `UserPrincipalFactory` and the authz `user` resource adapter all query through it.
3. Lookups that must see every row (uniqueness, login, password stores) keep using the base `User`, so a scoped subclass cannot hide an account from them.

See [Custom user model](../02-custom-user-model.md#who-uses-which-class) for which code uses which class.

## Variations

- **Set the column when the account is created.** `create()` inserts a base `User`, but a `users.create` hook may set any column of the `users` table on `ctx.input.user` (snippet below; the full hook shape is in [Add your own rules to account actions](05-add-rules-to-account-actions.md)).
- **Read your fields in a controller.** users-http's `@CurrentUser()` loads the signed-in user through the same model: [Current user argument](../../users-http/02-current-user.md).
- **Scope user lists by authorization.** Put `@AccessResource('users')` of `@spinajs/authz-orm` on `AppUser`; users runs its own unscoped lookups as `SYSTEM`. See [Custom user model](../02-custom-user-model.md).

```ts
// In a users.create hook: a column a before hook sets on the draft is on the inserted row.
public before(ctx: BeforeContext<'users.create'>): void {
  ctx.input.user.Department = ctx.input.data.Email.endsWith('@sales.acme.com') ? 'sales' : 'general';
}
```

## Pitfalls

- **Forgetting `true` in `asValue(RBAC_USER_MODEL, true)`** adds a second value instead of replacing `User`.
- **A scope class without the redeclared methods** leaves `whereAnything` undefined on your model, and `getUser()` fails.
- **Another table or connection breaks the stores.** Keep the subclass on `users` and `default`; the stores write through the base model's connection.
- **Register before the first lookup.** Define and register the model in a module your entry file imports, so requests, jobs and CLI commands see it.

## See also

- [Custom user model](../02-custom-user-model.md)
- [User model and metadata](../01-user-model.md)
- [Scopes and builder extensions](../../orm/16-scopes-and-builder-extensions.md)
- [Migrations](../../orm/10-migrations.md)
