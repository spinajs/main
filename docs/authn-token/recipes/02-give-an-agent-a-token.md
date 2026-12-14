# Give an AI agent a token that acts for a user

An AI assistant or an automation should do one task for the signed-in user: read the reports of one project, draft an invoice. Mint an `agent` token for that task. The agent gets its own identity, acts with the user's rights narrowed to the token's scope, expires within hours, and authorization decisions name the agent, not the user, as the actor.

## When to use

- An assistant calls your API on a user's behalf, and must never do more than that user.
- The task is short and well defined, and the token should die with it.
- You want to tell the agent's requests apart from the user's own in authorization rules and decisions.

## What you need

- Packages: `@spinajs/authn-token` with its migration, `@spinajs/users` (its `PrincipalFactory` builds the agent principal), and [`@spinajs/authz`](../../authz/README.md).
- The `token` strategy in `authn.strategies`, as in the [quick start](../README.md#quick-start).
- `authn.token.agentMaxTtlMinutes` (default `1440`): the longest life of an agent token. `authn.token.maxTtlDays` applies too.

```ts
export default {
  authn: {
    strategies: [{ name: 'token', service: 'TokenStrategy' }],
    token: { agentMaxTtlMinutes: 120 },
  },
};
```

## Steps

1. Create the token with `kind: 'agent'` and `scope.agent: true`. List the permissions and resources the task needs. An agent token takes no `roles` and no `profile`.
2. Give the plaintext to the agent runtime only, and keep the token id with the task.
3. When the task ends, revoke the token. Do not wait for the expiry.

```ts sample
import { TokenService } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

export interface AgentGrant {
  readonly tokenId: string;
  readonly plaintext: string;
}

/** Lets the report assistant read the reports of one project for at most 30 minutes, acting for `user`. */
export async function startReportTask(user: IdentityRef, projectId: string): Promise<AgentGrant> {
  const tokens = await DI.resolve(TokenService);
  const now = new Date();
  const result = await tokens.create(
    user,
    {
      name: `report assistant, project ${projectId}`,
      kind: 'agent',
      expiresAt: new Date(now.getTime() + 30 * 60_000),
      scope: { agent: true, permissions: ['report:read'], resources: [{ type: 'project', id: projectId }] },
    },
    { now, purpose: 'request' },
  );
  if (!result.ok) {
    // invalid_expiry: beyond authn.token.agentMaxTtlMinutes; invalid_scope: roles, a profile, or a malformed scope.
    throw new Error(`agent token refused: ${result.code}`);
  }
  return { tokenId: result.record.id, plaintext: result.plaintext };
}

/** The task is done: the assistant's token stops working at once. */
export async function finishReportTask(user: IdentityRef, grant: AgentGrant): Promise<void> {
  const tokens = await DI.resolve(TokenService);
  await tokens.revoke(user, grant.tokenId, { now: new Date(), purpose: 'request' });
}
```

4. The agent calls the API with `Authorization: Bearer spt_…`. Its caller is not the user. To see who it is, authenticate the token from code:

```ts sample
import { AuthnService } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

/** "agent:<token id> for user:<uuid>", or null when the token is refused. */
export async function describeCaller(token: string): Promise<string | null> {
  const authn = await DI.resolve(AuthnService);
  const result = await authn.authenticate({ kind: 'bearer', token }, { now: new Date(), purpose: 'request' });
  if (result.status !== 'success') {
    return null;
  }
  const actingFor = result.delegation ? ` for ${result.delegation.onBehalfOf.type}:${result.delegation.onBehalfOf.id}` : '';
  return `${result.identity.type}:${result.identity.id}${actingFor}`;
}
```

## How it works

```mermaid
sequenceDiagram
  participant App as Your code
  participant S as DbTokenService
  participant Agent
  participant A as AuthnService
  participant Z as Authorization
  App->>S: create(user, kind agent, scope)
  S-->>App: plaintext, record.id
  App->>Agent: plaintext
  Agent->>A: Bearer spt_...
  A->>S: validate (TokenStrategy)
  S-->>A: agent:<token id>, ceiling, delegation inherit for the user
  A->>Z: Principal agent, onBehalfOf user
  Z->>Z: user's rights AND agent ceiling
  App->>S: revoke(user, id) when the task ends
```

- `validate` answers the identity `{ type: 'agent', id: <token id> }`, a ceiling with the token's permissions and resources and the deny reason `out_of_scope`, and the delegation `{ onBehalfOf: user, mode: 'inherit' }`.
- Under `inherit`, authorization judges the user and applies the agent's ceiling on top, so the agent needs no grants of its own and never gets more than the user. See [Limit a token or an agent](../../authz/recipes/04-limit-a-token-or-an-agent.md).
- The owner's status is read on every use: a banned or deleted user stops their agents' tokens at once.

Details: [Token roles, scopes and agent tokens](../03-token-scopes.md).

## Variations

- **Stop every agent of a user.** `revokeAllFor(user, ctx)` revokes the user's API tokens and agent tokens together, for example when an incident is reported for the account. A password reset does it too while `authn.local.reset.revokeTokens` is on (the default).
- **Let the user revoke from the account page.** Agent tokens are listed by `TokenService.list(user)` and the `/user/tokens` routes of `@spinajs/authn-http` like any other token.
- **Shorten a running task.** `update(user, id, { expiresAt })` moves the expiry earlier. Roles cannot be added to an agent token.
- **Rules for agents only.** The principal carries `authn.method = 'token'` and type `agent`, so an authorization condition can deny a permission to agents that users keep.

## Pitfalls

- **Roles or a profile on an agent token.** Both are refused with `invalid_scope`. An agent's limits are its `scope.permissions` and `scope.resources`.
- **`scope.agent` missing.** `kind: 'agent'` needs `scope.agent: true`, and any other kind refuses it.
- **Long tasks.** The expiry is capped by `agentMaxTtlMinutes`. Mint a new token for the next step instead of raising the cap for every agent.
- **An empty `resources` list.** `resources: []` covers nothing. Leave the key out when the agent may touch any resource the user can.
- **Agents from the CLI.** `authn:token-create` mints only `pat` and `service` tokens.

## See also

- [Token roles, scopes and agent tokens](../03-token-scopes.md)
- [Issue a token that can do only one job](01-issue-a-token-for-one-integration.md)
- [Rotate a token without downtime and shut down a leaked one](03-rotate-and-revoke-tokens.md)
- [Limit a token or an agent](../../authz/recipes/04-limit-a-token-or-an-agent.md) in authz
