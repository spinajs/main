# Grant and revoke access at runtime

Every change to authorization data goes through `AuthzAdmin`: a command bus that checks the actor's permission, runs the admin guard, applies a batch in one transaction, then drops cached decisions, emits events and audits each command. You send commands; you never write the `authz_*` tables.

## When to use

- Onboarding, invitations, transfers: a flow changes who holds which role where.
- An admin screen previews a change before saving it.
- Other systems must hear about access changes (mail the user, update a CRM, alert security).

## What you need

- Packages: `@spinajs/authz` and the model that owns the data: `@spinajs/authz-rbac` for assignments, sets, links and rules; `@spinajs/authz-abac` for policies.
- The admin permissions declared and granted to your admins. The core registers none: `authz:assignments.manage` for assignment commands, `authz:links.manage`, `authz:rules.manage`, `authz:policies.manage`, `authz:scope.manage`, and `authz:<kind>.read` for `list()` ([Permissions](../10-authz-admin.md#permissions)).
- A guard and a backend: authz-rbac's config sets `DefaultAdminGuard`; set `authz.admin.backend: 'DbAuthzAdminBackend'` for a database ([Configuration](../10-authz-admin.md#configuration)).

## Steps

1. Build the commands of one change. A batch is all or nothing.
2. Run them with `authz().admin().execute(actor, commands, opts)`:
   - `reason` goes to the audit entry of every command;
   - `idempotencyKey` makes a retried request return the first result instead of applying twice;
   - `dryRun: true` validates, checks and guards, applies, then rolls back: a preview for admin screens.
3. Read the results: one per command, `ok: true` with `affected`, or `ok: false` with an error `code` and `field` at the failing index. `executeOrThrow(actor, commands, opts)` runs the same batch and throws the first failure as `AuthzAdminFailure` instead, as the sample does.
4. React to committed changes with an `AuthzEventSink`.

```ts sample
import { Injectable, Singleton } from '@spinajs/di';
import { AuthzEventSink, authz } from '@spinajs/authz';
import type { AuthzCommand, AuthzCommandResult, AuthzEvent, PrincipalRef } from '@spinajs/authz';
import '@spinajs/authz-rbac';

// Moves a user's accountant role from one org to another, in one transaction.
export async function transferAccountant(userId: string, fromOrg: string, toOrg: string, requestId: string, preview = false): Promise<readonly AuthzCommandResult[]> {
  const user: PrincipalRef = { type: 'user', id: userId };
  const commands: AuthzCommand[] = [
    { kind: 'assignment.revokeWhere', scope: { type: 'org', id: fromOrg }, subject: user, role: 'accountant' },
    { kind: 'assignment.grant', subject: user, role: 'accountant', scope: { type: 'org', id: toOrg } },
  ];
  return authz().admin().executeOrThrow(authz().current(), commands, { reason: 'org transfer', idempotencyKey: requestId, dryRun: preview });
}

/** Tells the security channel about every committed role change. */
@Singleton()
@Injectable(AuthzEventSink)
export class SecurityChannelSink extends AuthzEventSink {
  async publish(events: readonly AuthzEvent[]): Promise<void> {
    const roleChanges = events.filter((e) => e.type === 'RoleAssigned' || e.type === 'RoleRevoked');
    if (roleChanges.length === 0) return;
    await fetch('https://chat.example.com/hooks/security', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(roleChanges.map((e) => ({ type: e.type, actor: e.actor, at: e.at, data: e.data }))),
    });
  }
}
```

## How it works

```mermaid
sequenceDiagram
  participant App
  participant Admin as AuthzAdmin
  participant Service as AuthzService
  participant Backend as AuthzAdminBackend
  participant Bus as ChangeBus
  participant Sinks as AuthzEventSink(s)
  App->>Admin: execute(actor, commands, opts)
  Admin->>Admin: validate each command
  Admin->>Service: actor's permission, fresh and unconditional
  Admin->>Backend: transaction: guard, then apply each command
  Admin->>Bus: publish change tags
  Bus->>Service: invalidate cached decisions
  Admin->>Sinks: publish events
  Admin-->>App: one result per command
```

- The actor needs each command's permission at the command's scope, checked **fresh** (no cache) and **unconditionally**: a conditional allow is not enough, because a command has no row.
- The guard (`DefaultAdminGuard`) stops escalation, self-lockout and removing the last privileged holder. `SYSTEM` skips the guard, not the permission check.
- After the commit, one `AuthzChange` with the handlers' tags goes out on the `ChangeBus`; every domain drops the cached decisions those tags name, and clients connected through `@spinajs/authz-http` or `@spinajs/http-socket` get an `authz.changed` push.
- Events, the change and the audit run after the commit; their failures are logged and never undo the batch. Secrets (`token`, `secret`, `password` keys) are removed from events and audit entries.

Full flow and every command: [AuthzAdmin](../10-authz-admin.md).

## Variations

- **One command, typed sugar.** `authz().admin().assign(actor, { subject, role, scope, expiresAt })`, `revoke(actor, id)`, `createLink(...)`, `setScopeAttributes(actor, scope, patch)`; each throws `AuthzAdminFailure` instead of returning a failed result.
- **Product rules on commands.** A before hook on `authz.admin.command` refuses or narrows a command ("contractors need an expiry"); the batch then fails with `hook:<code>`. See [Action hooks](../15-action-hooks.md#admin-commands).
- **Several nodes.** The default `InProcessChangeBus` reaches only this process; set `authz.bus.service: 'MessageBusChangeBus'` from [`@spinajs/authz-cache`](../../authz-cache/README.md) so every node drops its caches ([Drop cached decisions on every process](../../authz-cache/recipes/01-drop-cached-decisions-on-every-process.md)).
- **Admin screens over HTTP.** `@spinajs/authz-http-admin` serves `POST /authz/commands` and REST routes over the same service ([authz-http-admin](../../authz-http-admin/README.md)).
- **Who holds it?** `admin().list(actor, { kind: 'holders', scope, permission })` lists the holders of a permission on a resource ([Holders](../13-holders.md)).
- **Commands of your own model.** Augment `AuthzCommandMap` and register an `AuthzWriteHandler`; guard, hooks, audit, events and idempotency then treat your kind like a built-in one ([Writing a model with admin commands](../10-authz-admin.md#writing-a-model-with-admin-commands)).

## Pitfalls

- **No guard configured, no writes.** Without `authz.admin.guard.service` every call throws `AuthzConfigError`. Importing `@spinajs/authz-rbac` sets `DefaultAdminGuard` through its config.
- **The memory backend is per process.** `MemoryAuthzAdminBackend` (the default) keeps versions and idempotency keys in memory; use `DbAuthzAdminBackend` in production.
- **A failed batch is not an exception from `execute`.** Read the results; only the sugar methods throw.
- **A link token is shown once**, in the result of `link.create`. A replayed idempotency key for `createLink` fails with `conflict`.

## See also

- [AuthzAdmin](../10-authz-admin.md)
- [Caching and change propagation](../06-caching-and-change-propagation.md)
- [Assigning roles](../../authz-rbac/04-assigning-roles.md) in authz-rbac
- [Admin guard](../../authz-rbac/09-admin-guard.md) in authz-rbac
