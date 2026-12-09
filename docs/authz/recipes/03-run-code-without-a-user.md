# Run code without a signed-in user

Cron jobs, CLI scripts, webhooks and queue consumers run with no request, so `authz().current()` is `UNATTENDED` and every check denies it. Choose who the code acts as, on purpose: `SYSTEM` for maintenance, or a real user for work done on their behalf. `runAs` sets the principal for everything the callback awaits and writes an audit entry with your reason.

## When to use

- A nightly job purges, archives or recalculates data.
- A webhook or import acts for the user who configured it.
- A script must call services that check permissions internally.

## What you need

- Packages: `@spinajs/authz`
- The root `AuthzService` booted ([Protect an operation with a permission](01-protect-an-operation.md)).

## Steps

1. Pick the principal. `SYSTEM` is allowed everything without asking any model; use it only for code you would trust with full access. For work on a user's behalf, build that user's principal: their own grants then apply.
2. Wrap the work in `authz().runAs(principal, reason, fn)`. The reason is required and goes to the audit log.
3. Inside the callback, code checks as usual with `authz().current()`. Services deep in the call stack see the same principal through the async request store.

```ts sample
import { SYSTEM, authz } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';

export async function purgeDraftInvoices(ids: readonly string[]): Promise<void> {
  await authz().runAs(SYSTEM, 'cron:purge-draft-invoices', async () => {
    for (const id of ids) {
      await deleteInvoice(id);
    }
  });
}

// A webhook imports invoices with the rights of the user who connected the integration.
export async function importForUser(userId: string, orgId: string): Promise<void> {
  const owner: Principal = { type: 'user', id: userId, authenticated: true, source: 'webhook', attributes: {} };
  await authz().runAs(owner, `webhook:import org=${orgId}`, async () => {
    await authz().assert(authz().current(), 'invoice:create', { type: 'org', id: orgId });
    // ... insert the imported invoices
  });
}

// Shared service code: it neither knows nor cares who calls it.
async function deleteInvoice(id: string): Promise<void> {
  await authz().assert(authz().current(), 'invoice:delete', { type: 'invoice', id });
  // ... delete the row
}
```

## How it works

- `runAs` runs `fn` in a new async request store with `Principal` set to your principal and a fresh decision cache, so no decision of the outer caller leaks in. The route's stored decision and `@Unscoped` mark are dropped for the callback.
- It preloads the principal for the models (unless it is `SYSTEM` or `UNATTENDED`) and records a `runAs` audit entry with the reason when `authz.audit.runAs` is on (the default).
- The engine recognises `SYSTEM` and `UNATTENDED` by identity. `SYSTEM` is allowed at once: no model runs, every field except `authz.fields.neverRead` is granted, and the check is audited as `system`. A copy of `SYSTEM`, or any principal of type `system` or `unattended` that is not the singleton, is denied `unattended`.
- A built user principal carries only what you put in it. Conditions that read `principal.attributes.*` or `principal.authn.*` see nothing you did not set, and a condition on a missing attribute fails closed.

See [Checking permissions](../03-checking-permissions.md#important-behaviour) and [Audit](../11-audit.md).

## Variations

- **Queue jobs** pick their principal declaratively: `@Job({ runAs: 'initiator' })` runs the handler as whoever emitted the message, `@Job({ runAs: 'system' })` as `SYSTEM` (it also needs `@SystemTask(reason)` or `access`). See [Job authorization](../../authz-queue/01-job-authorization.md).
- **CLI commands** of your own: extend `AuthzCliBase` (`@spinajs/authz/cli`), which runs the command body as `SYSTEM`; see [Host, boot and configuration](../04-host-boot-and-configuration.md#services-and-extension-points).
- **A service account with limited rights**: give a principal of type `service` its own role (`authz.rbac.serviceRoles` in authz-rbac), or cap it with a ceiling ([Limit a token or an agent](04-limit-a-token-or-an-agent.md)).
- **Quiet audit**: `authz: { audit: { runAs: false } }` stops the `runAs` entries, per domain if needed.

## Pitfalls

- **Do not swap `current()` for `SYSTEM` to "make it work".** An unattended check failing is the signal that the code path needs an explicit decision. Wrap the smallest block that needs it, with a reason someone can grep for.
- **`runAs` needs a non-empty reason**; an empty one throws `AuthzConfigError`.
- **A spread copy of `SYSTEM` is not `SYSTEM`.** `{ ...SYSTEM }` is denied `unattended`. Import the constant.
- **Fire-and-forget work escapes the scope** only if it is started outside `fn`. Anything `fn` awaits, or starts inside it, keeps the principal.

## See also

- [How a check works](../01-check-flow.md#important-behaviour)
- [Installing authz without authn](../14-installing-without-authn.md): building principals yourself
- [Limit a token or an agent](04-limit-a-token-or-an-agent.md)
