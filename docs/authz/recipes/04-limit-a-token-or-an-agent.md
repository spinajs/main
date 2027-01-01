# Limit a token or an agent to part of a user's rights

An API key, an integration or an AI agent often acts for a user but should not get everything the user may do. A **ceiling** on the principal caps its permissions, resources and lifetime; **delegation** (`onBehalfOf`) lets an agent act for a user without ever exceeding that user. Models cannot widen either.

## When to use

- A user creates an API key for a reporting tool: read-only, one org, 90 days.
- An AI assistant drafts invoices for the signed-in user and must never approve them.
- A bot with its own role acts for a user, and both must be allowed.

## What you need

- Packages: `@spinajs/authz`
- A place where the principal is built: your authentication code, or a principal source of `@spinajs/authz-http` ([Principal sources](../../authz-http/04-principal-sources.md)).

## Steps

1. For a key or token, build the user's principal with a `ceiling`. Permission entries are globs; resources cover themselves and everything below them; `reason` replaces the deny code `ceiling`.
2. For an agent, build a principal of type `agent` with `onBehalfOf: user`:
   - `delegation: 'inherit'`: the models judge the user, the agent is recorded as the actor, and the agent's ceiling still applies. The agent needs no grants of its own.
   - `delegation: 'intersect'` (the default): the models judge the agent **and** the user; both must be allowed, and the residuals and fields of both are ANDed.
3. Check with that principal like any other, or run code as it with `runAs`.

```ts sample
import { authz } from '@spinajs/authz';
import type { Decision, Principal } from '@spinajs/authz';

const DAY = 24 * 3600 * 1000;

export function reportingKey(userId: string, orgId: string): Principal {
  return {
    type: 'user',
    id: userId,
    authenticated: true,
    source: 'api-key',
    attributes: {},
    ceiling: {
      permissions: ['invoice:read', 'report:*'],
      resources: [{ type: 'org', id: orgId }],
      expiresAt: new Date(Date.now() + 90 * DAY),
      reason: 'api_key_scope',
    },
  };
}

export function invoiceAssistant(user: Principal): Principal {
  return {
    type: 'agent',
    id: 'invoice-assistant',
    authenticated: true,
    source: 'agent',
    attributes: {},
    onBehalfOf: user,
    delegation: 'inherit',
    ceiling: { permissions: ['invoice:read', 'invoice:create'] },
  };
}

// The assistant may draft in an org where the user may create invoices, and never approve.
export async function assistantMay(user: Principal, orgId: string, invoiceId: string): Promise<{ draft: Decision; approve: Decision }> {
  const agent = invoiceAssistant(user);
  return {
    draft: await authz().check({ principal: agent, permission: 'invoice:create', resource: { type: 'org', id: orgId } }),
    approve: await authz().check({ principal: agent, permission: 'invoice:approve', resource: { type: 'invoice', id: invoiceId } }),
  };
}
// approve: { allowed: false, reason: { code: 'ceiling' } } even when the user may approve
```

## How it works

```mermaid
flowchart LR
  Agent[agent invoice-assistant] -->|onBehalfOf, inherit| User[user 42]
  Agent --> C1[agent ceiling]
  User --> C2[user ceiling, if any]
  C1 --> Models[models judge user 42]
  C2 --> Models
  Models --> Decision[decision, actor = agent]
```

- The engine applies every ceiling on the chain before any model runs. A permission no glob matches, a resource outside the listed nodes, or a passed `expiresAt` denies with `ceiling` (or the ceiling's `reason`), priority 200, whatever the models say.
- On a type-level check (a list), `resources` narrows the residual to rows under those nodes instead of denying.
- A ceiling only takes away: inside it, no permit still gives `no_access`.
- `inherit` runs the models as the delegate; `intersect` runs the check for the agent, runs it again for the delegate and ANDs both. A forbidden delegate (`SYSTEM`, `UNATTENDED`, a malformed principal) denies `delegate`.
- The chain may be at most `authz.engine.maxDelegation` hops long (default 2); a longer chain or a cycle throws `AuthzConfigError`.
- The ceiling, `onBehalfOf` and `delegation` are part of the decision cache key, so a key and its user never share cached answers.

Details: [How a check works](../01-check-flow.md#how-it-works), steps 6 and 9.

## Variations

- **Role switch.** `ceiling: { roles: ['viewer'] }` keeps only the RBAC assignments of those roles, by the assigned role's own name. The core does not deny on `roles` alone; RBAC filters. See [Token roles](../../authz-rbac/10-token-roles.md) in authz-rbac.
- **Share links** are principals of type `link` with a ceiling built from the link; see [Share links](../../authz-rbac/08-share-links.md).
- **An agent with its own rights**: give the `agent` principal a role (an RBAC assignment to `agent:invoice-assistant`) and use `delegation: 'intersect'`, so it acts only where both it and the user are allowed.
- **Row level security** (`authz:rls`) follows the delegation. Under `inherit` the policies hold the user's rights; under `intersect` the agent's permits and the denies of both, while lists give such an agent no row. Of a ceiling the policies hold the `roles` only: the check enforces the `permissions`, `resources` and `expiresAt` of the agent and of the user. A policy may therefore show more rows than the check allows, so check a row before you use it. See [Row level security](../../authz-orm/02-plan-term-compilers.md#row-level-security-applyrls) in authz-orm.
- **Impersonation**: `authz().covers(admin, target)` answers whether the admin's permissions strictly contain the target's, the impersonation rule ([`summary` and `covers`](../03-checking-permissions.md#summary-and-covers)).

## Pitfalls

- **A ceiling on a spread copy of another principal replaces that principal's ceiling.** Build the capped principal from the user's ref, not `{ ...user, ceiling }` of a principal that may already carry one.
- **`expiresAt` must be a `Date`.** Any other value makes the ceiling malformed, which denies `ceiling` everywhere.
- **`resources: []` covers nothing**, so the principal can do nothing. Leave the key out for "any resource".
- **Pass the principal where it is used.** `authz().current()` returns the request's principal; a capped principal you built must go to `check` or `runAs`.

## See also

- [Run code without a signed-in user](03-run-code-without-a-user.md)
- [Principal and authz](../../authn/07-principal-and-authz.md) in authn
- [Installing authz without authn](../14-installing-without-authn.md)
