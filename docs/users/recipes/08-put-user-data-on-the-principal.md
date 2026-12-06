# Put user data on the principal for authorization rules

Copy facts from the user record (department, plan, a column of your own) onto every user principal with a `PrincipalAttributeProvider`. Authorization conditions then read them as `principal.attributes.<key>`, so a policy such as "only finance exports invoices" needs no code in the route.

## When to use

- An ABAC policy or an RBAC rule decides on something the application stores about the user.
- Several routes need the same per-user fact, and you do not want each to load the user again.
- The fact comes from a related table (tenant membership) and should be read once per principal build.

## What you need

- Packages: `@spinajs/users`, `@spinajs/authz`, and `@spinajs/authz-abac` for policies (or `@spinajs/authz-rbac` rules with `when`).
- A model that reads conditions: `authz.models` lists `'AbacModel'`; see [`@spinajs/authz-abac`](../../authz-abac/README.md).
- The user data the provider reads: [metadata](03-store-your-own-data-on-a-user.md) or a [column of your own](04-add-columns-to-the-user-model.md).

## Steps

1. Extend `PrincipalAttributeProvider` and return a small object from `attributes(user, principal)`. `user` is the record, `Metadata` populated.
2. Register it with `@Injectable(PrincipalAttributeProvider)` in a module imported before boot.
3. Return defaults instead of throwing: a provider that throws fails the sign-in.

```ts sample
import { Injectable } from '@spinajs/di';
import type { Principal } from '@spinajs/authz';
import { PrincipalAttributeProvider } from '@spinajs/users';
import type { User } from '@spinajs/users';

@Injectable(PrincipalAttributeProvider)
export class OrganisationAttributes extends PrincipalAttributeProvider {
  public async attributes(user: User, _principal: Principal): Promise<Readonly<Record<string, unknown>>> {
    return {
      department: user.Metadata?.['hr:department'] ?? null,
      plan: user.Metadata?.['billing:plan'] ?? 'free',
    };
  }
}
```

4. Write the rule against the attribute. This ABAC policy denies `invoice:export` to everyone outside finance (`invoice:export` is a permission your application declares):

```ts
// config/authz.ts
export default {
  authz: {
    models: ['RbacModel', 'AbacModel'],
    abac: {
      policies: [
        {
          id: 'invoice-export-finance-only',
          effect: 'deny',
          permissions: ['invoice:export'],
          when: { not: { attr: 'principal.attributes.department', eq: 'finance' } },
          reason: 'finance_only',
        },
      ],
    },
  },
};
```

## How it works

1. When DI builds `UserPrincipalFactory`, it captures every registered `PrincipalAttributeProvider`, in registration order.
2. For each `user:<Uuid>` principal (sign-in, session resolve, a job run as its initiator), the factory starts from the attributes the login strategy asserted, then merges each provider's answer over them. A later provider wins over an earlier one.
3. The attributes are frozen on the principal.
4. At check time the condition compiler binds `principal.attributes.department` to its value. A missing attribute is UNKNOWN and fails closed.

See [Principal attribute providers](../10-principal-attribute-providers.md) and [Conditions](../../authz/07-conditions.md).

## Variations

- **Data from another table.** Resolve `AuthzService` inside `attributes()` and read as `SYSTEM`: [Tenant id from a membership table](../10-principal-attribute-providers.md#tenant-id-from-a-membership-table).
- **A column of your own model.** With a [custom user model](04-add-columns-to-the-user-model.md) the `user` argument is your subclass: `(user as AppUser).Department`.
- **Allow rather than deny.** Conditions also work on RBAC rules and ABAC permit policies; see [Policies](../../authz-abac/02-policies.md).
- **Remove a provider.** `DI.unregister(OrganisationAttributes)` before boot.

## Pitfalls

- **Register before boot.** The factory captures the list once; a provider registered later is ignored.
- **Do not inject `AuthzService`.** The provider is built while the authz domain is still building the factory; resolve it per call.
- **Keep it cheap.** It runs on every principal build, every sign-in and every job run as a user.
- **Attributes are computed when the principal is built.** A principal already built keeps the values it got, frozen; a changed department shows on the next build.
- **Agents get no provider attributes.** `agent:<id>` principals carry only what their token asserted.

## See also

- [Principal attribute providers](../10-principal-attribute-providers.md)
- [Principal factory](../09-principal-factory.md)
- [Conditions](../../authz/07-conditions.md)
- [`@spinajs/authz-abac`](../../authz-abac/README.md)
