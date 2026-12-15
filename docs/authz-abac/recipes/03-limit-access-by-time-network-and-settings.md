# Limit access by time, network and organisation settings

Some rules depend on the request, not on the user or the row: "payouts only from the office network", "agents work only in office hours", "an org admin can lock exports for their org". ABAC conditions read the request through `env.*` and a container's settings through `scope.<type>.*`. You pass the request facts to the check; admins change the settings at run time.

## When to use

- An action is allowed only from some IP ranges or at some hours.
- A customer org needs a switch that changes access for everyone in it, set by its own admin.
- A rule needs logic the operators do not have, such as "business days only".

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-abac`
- The ABAC model active: [Add an attribute rule on top of roles](01-add-an-attribute-rule-on-top-of-roles.md).
- For `scope.org.*`: an adapter or scope resolver that knows `org` nodes and the ancestors of your resources (`@spinajs/authz-orm` builds them for ORM models, [Access resources](../../authz-orm/04-access-resources.md)), and a `ScopeAttributeStore` to keep written settings (`DbScopeAttributeStore` of authz-orm, or `MemoryScopeAttributeStore`; see [Scope attributes](../../authz/09-adapters-and-resolvers.md#scope-attributes)).
- For writes through `AuthzAdmin`: the permission `authz:scope.manage` declared and granted to org admins.

## Steps

1. Declare a schema for the org settings and the policies that read them, the network and the clock.

```ts
// config/authz.ts
export default {
  authz: {
    permissions: {
      'payout:create': { types: ['org'] },
      'invoice:export': { types: ['org'] },
      'authz:scope.manage': { types: ['org'] },
    },
    scopes: {
      attributes: {
        org: {
          schema: { type: 'object', properties: { exports: { type: 'object', properties: { locked: { type: 'boolean' } } } } },
          defaults: { exports: { locked: false } },
        },
      },
    },
    abac: {
      policies: [
        { id: 'payouts-from-office-network', effect: 'deny', permissions: ['payout:create'],
          when: { not: { fn: 'ip.in', args: { cidrs: ['203.0.113.0/24', '2001:db8:10::/48'] } } },
          reason: 'outside_office_network', priority: 100 },
        { id: 'agents-in-office-hours', effect: 'deny', actorTypes: ['agent'], permissions: ['*'],
          when: { not: { fn: 'time.between', args: { from: '08:00', to: '18:00', tz: 'Europe/Warsaw' } } },
          reason: 'outside_office_hours', priority: 100 },
        { id: 'org-exports-locked', effect: 'deny', permissions: ['invoice:export'],
          when: { attr: 'scope.org.exports.locked', eq: true }, reason: 'exports_locked', priority: 100 },
      ],
    },
  },
};
```

2. Pass the request facts in `env`. `assert()` and `can()` take no `env`, so call `check()` and throw `AccessDenied` yourself. The engine adds `env.now` from its clock.
3. Let an org admin flip the setting with `setScopeAttributes`. It is a deep merge, validated against the schema; the next check of any resource under that org reads the new value.

```ts sample
import { AccessDenied, authz, definite } from '@spinajs/authz';
import '@spinajs/authz-abac';

export async function createPayout(orgId: string, clientIp: string): Promise<void> {
  const decision = await authz().check({
    principal: authz().current(),
    permission: 'payout:create',
    resource: { type: 'org', id: orgId },
    env: { ip: clientIp },
  });
  if (!definite(decision)) throw new AccessDenied(decision);
  // ... create the payout
}

export async function lockExports(orgId: string, locked: boolean): Promise<void> {
  await authz().admin().setScopeAttributes(authz().current(), { type: 'org', id: orgId }, { exports: { locked } });
}
```

## How it works

- `env.*` is bound when the check runs: `env.ip` from what you passed, `env.now` from the engine's `AuthzClock`. `ip.in` reads `env.ip` unless you give it `ip`; `time.between` reads `env.now` on the wall clock of `tz` ([Built-in functions](../03-conditions.md#services-and-extension-points)).
- A condition that reads `env.*` marks the decision uncacheable, so a cached "yes" never outlives the request it was made for.
- `scope.org.exports.locked` reads the attributes of the nearest `org` node among the resource's ancestors: the schema defaults, then the adapter's values, then the store's row. An `org` resource is its own nearest `org` node.
- `setScopeAttributes` runs as an `AuthzAdmin` batch: permission `authz:scope.manage` at the org, schema validation, one transaction, then a change that drops cached decisions ([AuthzAdmin](../../authz/10-authz-admin.md)).

## Variations

- **A function of your own.** Extend `KleeneConditionFunction`, register it as `ConditionFunction` before the domains boot, and call it by name: `{ fn: 'time.businessDay', args: { tz: 'Europe/Warsaw' } }`. A full example is on [Conditions](../03-conditions.md#condition-function-custom-implementation).
- **Ranges per org.** An argument may be a `{ ref }`: `{ fn: 'ip.in', args: { cidrs: { ref: 'scope.org.network.cidrs' } } }` lets each org keep its own office ranges as a setting.
- **Compare with a setting.** `{ attr: 'principal.attributes.clearance', gte: { ref: 'scope.org.minClearance' } }` compares the caller with a value the org admin sets.
- **Only during an incident.** Give a policy `expiresAt` and it stops applying at that instant, with no reload; [Change policies at run time](04-change-policies-at-run-time.md) writes one from code.

## Pitfalls

- **No `env.ip`, no payout.** `ip.in` without an address is UNKNOWN, and a deny reads UNKNOWN as "yes". Every `can()` or `assert()` of `payout:create` is denied, because they pass no `env`, and the decision reports `no_access` instead of `outside_office_network`.
- **A setting read needs a resource id.** A type-level check (`{ type: 'org' }`) cannot find the org's settings: the deny answers `needs_subject`. A permit that reads `scope.<type>.*` there makes the model's vote fail.
- **A setting the org lacks fails the vote.** A `scope.<type>.*` path that does not resolve throws, and the engine counts the model as a deny (`model_error`). Give every attribute a schema default.
- **Settings and time cannot filter lists by row.** A condition on `scope.org.*` makes a policy row-dependent, which a `list: true` permission refuses at boot. `env.*` is fine: it decides the whole list at once ([Lists](../04-lists.md)).
- **Wall-clock rules and daylight saving.** On the night the clocks go back the repeated hour counts twice; on the night they go forward the skipped hour never comes.

## See also

- [Conditions](../03-conditions.md)
- [Conditions](../../authz/07-conditions.md) in authz: the language and the compiler
- [Scope attributes](../../authz/09-adapters-and-resolvers.md#scope-attributes) in authz
- [Limit a token or an agent to part of a user's rights](../../authz/recipes/04-limit-a-token-or-an-agent.md)
