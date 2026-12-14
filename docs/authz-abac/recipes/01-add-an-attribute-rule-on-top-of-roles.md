# Add an attribute rule on top of roles

Roles say who may approve an invoice. Some rules are not about roles: "only with MFA", "agents never delete", "everyone in finance may read invoices". Write them as ABAC policies in config, next to RBAC; the engine combines both votes, so a deny policy beats any role and a permit policy grants without one.

## When to use

- A role is right, but the action needs an extra condition: a second factor, a principal type, a department.
- One rule must hold for every role, including roles added later.
- A group of users needs access that follows an attribute, not an assignment.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-rbac`, `@spinajs/authz-abac`
- A working RBAC setup: [Protect an operation with a permission](../../authz/recipes/01-protect-an-operation.md).
- Principals with the facts the rules read: `principal.authn.assurance` comes from `@spinajs/authn` ([Principal and authorization](../../authn/07-principal-and-authz.md)), `principal.attributes.*` from your principal factory or attribute providers.

## Steps

1. Import `@spinajs/authz-abac` once at startup, before the authz domain boots. The import registers `AbacModel` under `AuthorizationModel`.
2. Add `'AbacModel'` to `authz.models` next to `'RbacModel'`.
3. Write the rules under `authz.abac.policies`. Every permission a policy names exactly must be declared in `authz.permissions`.

```ts
// config/authz.ts
export default {
  authz: {
    permissions: {
      'invoice:read': {},
      'invoice:approve': {},
      'invoice:delete': {},
    },
    models: ['RbacModel', 'AbacModel'],
    rbac: {
      roles: {
        accountant: { scopeTypes: ['org'], grants: ['invoice:read', 'invoice:approve', 'invoice:delete'] },
      },
    },
    abac: {
      policies: [
        // Deny: beats every role.
        { id: 'approvals-need-mfa', effect: 'deny', permissions: ['invoice:approve', 'invoice:delete'],
          when: { not: { attr: 'principal.authn.assurance', eq: 'aal2' } },
          reason: 'mfa_required', priority: 100 },
        { id: 'agents-never-delete', effect: 'deny', actorTypes: ['agent'], permissions: ['*:delete'],
          reason: 'agents_read_only' },
        // Permit: grants without a role.
        { id: 'finance-reads-invoices', effect: 'permit', permissions: ['invoice:read'], principalTypes: ['user'],
          when: { attr: 'principal.attributes.dept', eq: 'finance' } },
      ],
    },
  },
};
```

4. Check as usual. Read `decision.reason.code` to tell the user what to do: here a missing second factor becomes a step-up prompt instead of a plain 403.

```ts sample
import { AccessDenied, authz, definite } from '@spinajs/authz';
import '@spinajs/authz-abac';

export async function approveInvoice(invoiceId: string): Promise<'approved' | 'step-up'> {
  const decision = await authz().check({ principal: authz().current(), permission: 'invoice:approve', resource: { type: 'invoice', id: invoiceId } });
  if (!definite(decision)) {
    if (decision.reason?.code === 'mfa_required') return 'step-up';
    throw new AccessDenied(decision);
  }
  // ... approve the invoice
  return 'approved';
}
```

## How it works

- At boot `AbacModel.init` loads `authz.abac.policies` through a `ConfigPolicyStore` and checks every policy: its shape, its condition, and that each exact permission is registered. A bad policy fails the boot with `abac policy "<id>"` in the message.
- On a check, the model keeps the policies that name the permission and match the principal type, the actor type and the expiry, then compiles each `when` against the request ([The ABAC model](../01-abac-model.md#a-check)).
- The engine combines the RBAC and ABAC votes with `deny-overrides` by default: allowed when some model permits and no model denies. That is why `approvals-need-mfa` stops an accountant, and `finance-reads-invoices` lets a finance user read without the role.
- When several rules deny, the decision reports the reason with the lowest `priority`: 500 for a policy without one, 400 for `no_access`. `priority: 100` reports `mfa_required` ahead of `no_access`: a user without the role is asked for a second factor first, and denied `no_access` after it.
- `actorTypes: ['agent']` matches the acting principal: the agent, also under `inherit` delegation, where the check runs for the user it acts for. `principalTypes` matches the principal or one of its companions ([Policies](../02-policies.md#policy-fields)).

## Variations

- **Another name, another domain.** `authz.combine` routes models by their `name` (`'abac'`), not by class: `combine: { default: { algorithm: 'deny-overrides', models: ['rbac', 'abac'] } }`. A child domain lists `'AbacModel'` in `authz.domains.<name>.models` and gets its own instance.
- **Policies shipped by a package.** `authz.abac.policies` is concatenated across config files, so a feature package can ship its own rules and the app adds more.
- **Narrow a grant to fields.** A permit can carry `fields: { read: ['*', '!salary'] }`; the permission must be declared with `fields: true` ([Decide on the row and filter its fields](../../authz/recipes/02-decide-on-the-row.md)).
- **Pass options to the model.** To pass `AbacModelOptions` (its stores, condition functions, `retryMs`), build the model yourself and register it as a named factory: see the [Quick start](../README.md#quick-start).

## Pitfalls

- **A missing attribute denies.** A comparison on a missing value is UNKNOWN, which a deny reads as "yes". `approvals-need-mfa` therefore also denies service principals without `authn` facts, and reports `no_access` for them, not `mfa_required`. Narrow the policy with `principalTypes: ['user']` when that is not wanted.
- **A permit opens access on its own.** Under `deny-overrides` an ABAC permit needs no role. Give permits a `principalTypes` and a tight `when`.
- **Broad globs cost a vote everywhere.** `permissions: ['*']` routes the ABAC model to every check. Prefer exact permissions or a resource glob such as `invoice:*`.
- **Two models named `abac` fail the boot.** Keep one ABAC model per domain and give it every store.

## See also

- [Policies](../02-policies.md)
- [Conditions](../03-conditions.md)
- [Find out why a check denied](../../authz/recipes/05-find-out-why-a-check-denied.md)
- [Limit a token or an agent to part of a user's rights](../../authz/recipes/04-limit-a-token-or-an-agent.md)
- [Roles and permissions](../../authz-rbac/03-roles-and-permissions.md) in authz-rbac
