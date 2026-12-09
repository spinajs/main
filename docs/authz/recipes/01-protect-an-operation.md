# Protect an operation with a permission

Declare a permission, let a role grant it, and check it before the code acts. The check runs anywhere: a service, a job, a CLI command, a controller. A caller without the permission gets `AccessDenied`, which `@spinajs/http` turns into a 403.

## When to use

- A service method must refuse callers who may not perform it: approve an invoice, delete a project.
- A UI must show or hide an action depending on what the caller may do.
- You start a new app and want the smallest working authorization setup.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-rbac` (the role model), `@spinajs/di`
- The RBAC tables migrated, or memory stores for a first try: see [Database storage](../../authz-rbac/02-database-storage.md) in authz-rbac.
- A principal for the caller. In an HTTP app `@spinajs/authn` and `@spinajs/authz-http` put it in the request store; elsewhere you build it ([Run code without a signed-in user](03-run-code-without-a-user.md)).

## Steps

1. Declare the permissions, activate the RBAC model and define a role that grants them. A permission is `resource:action`; its resource part is the resource type it is checked on.

```ts
// config/authz.ts
export default {
  authz: {
    permissions: {
      'invoice:read': {},
      'invoice:approve': { description: 'Approve an invoice for payment' },
      'invoice:create': { types: ['org'] },
    },
    models: ['RbacModel'],
    rbac: {
      roles: {
        accountant: { scopeTypes: ['org'], grants: ['invoice:read', 'invoice:approve', 'invoice:create'] },
      },
    },
  },
};
```

2. Give the role to a user at a scope. For the first admin use the CLI; app flows use `AuthzAdmin` ([Grant and revoke access at runtime](08-change-access-at-runtime.md)).

```sh
npx spinajs authz:assign user:42 accountant -s org:7
```

3. Boot the service once at startup. `authz()` is synchronous and throws `AuthzConfigError` until the domain has booted.
4. Check before acting. `assert` throws, `can` returns a boolean.

```ts sample
import { DI } from '@spinajs/di';
import { AuthzService, authz } from '@spinajs/authz';
import '@spinajs/authz-rbac';

export async function bootAuthz(): Promise<void> {
  await DI.resolve(AuthzService);
}

export async function approveInvoice(invoiceId: string): Promise<void> {
  const me = authz().current();
  await authz().assert(me, 'invoice:approve', { type: 'invoice', id: invoiceId });
  // ... approve the invoice
}

// A new invoice has no id yet: check the create against the org it goes into.
export async function createInvoice(orgId: string): Promise<void> {
  await authz().assert(authz().current(), 'invoice:create', { type: 'org', id: orgId });
  // ... insert the invoice
}

export async function invoiceToolbar(invoiceId: string): Promise<{ approve: boolean }> {
  return { approve: await authz().can(authz().current(), 'invoice:approve', { type: 'invoice', id: invoiceId }) };
}
```

## How it works

- At boot, `DefaultAuthzService` fills the permission registry from `authz.permissions`, resolves the models `authz.models` lists and runs the boot checks. A broken setup fails here, not at the first check.
- `authz().current()` reads the principal from the async request store; outside a request it is `UNATTENDED`, which every check denies.
- `assert` runs the check flow: the resource's ancestors are found (an invoice under its org), RBAC looks for an assignment of a role that grants the permission on that path, and the votes of all models are combined.
- A role assigned at `org:7` applies to every invoice under `org:7`, once the engine knows the tree: `@spinajs/authz-orm` builds it for ORM models ([Access resources](../../authz-orm/04-access-resources.md)), [a resource adapter](07-authorize-resources-outside-the-orm.md) for anything else.

The full flow is in [How a check works](../01-check-flow.md); every service method is in [Checking permissions](../03-checking-permissions.md).

## Variations

- **Guard an HTTP route** with `@Access('invoice:approve', { resource: fromParam('id', 'invoice') })` from `@spinajs/authz-http`: see [Protecting routes](../../authz-http/01-protecting-routes.md).
- **Filter a list query** with `.accessible('invoice:read')` from `@spinajs/authz-orm`; the permission needs `list: true`. See [Access lists](../../authz-orm/01-access-lists.md).
- **Several actions on one object** (which buttons to show): `authz().checkMany(me, ['invoice:approve', 'invoice:delete'], ref)` resolves the resource once.
- **Permissions that imply others**: `'invoice:approve': { implies: ['invoice:read'] }` makes every grant of approve also grant read.
- **Always read the store**: `consistency: 'fresh'` on a permission skips the decision caches for it. Use it for deletes, payouts and admin actions.

## Pitfalls

- **No model, no access.** Without `authz.models`, root boots with no model and every check denies `no_access`; the boot log lists the registered model names.
- **An unregistered permission throws** `UnknownPermission`; it is a programming error, not a "no".
- **A glob is not a permission.** `can(me, 'invoice:*', ref)` throws. Globs belong in grants and policies.
- **`can()` on a bare ref says yes to "allowed if the row matches".** For owner-style grants pass the row: [Decide on the row](02-decide-on-the-row.md).
- **Code without a request has no user.** A cron job's `current()` is `UNATTENDED` and is denied on purpose; see [Run code without a signed-in user](03-run-code-without-a-user.md).

## See also

- [Declaring permissions](../02-permissions.md)
- [Host, boot and configuration](../04-host-boot-and-configuration.md)
- [Roles and permissions](../../authz-rbac/03-roles-and-permissions.md) in authz-rbac
- [Permission checks in app tests](../../authz-testing/01-permission-checks-in-app-tests.md) in authz-testing
