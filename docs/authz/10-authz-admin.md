# AuthzAdmin

`AuthzAdmin` is the one write path for authorization data: role assignments, group membership, share links, rules, policies and scope attributes. It is a command bus: it validates each command, checks the actor's permission, runs a guard and applies the batch in one transaction, then invalidates caches, emits events and audits. No app writes `authz_*` tables directly (H22, B43).

The core owns the bus, scope attributes and `scope.forget`. The models own their commands: RBAC handles assignments, sets, links and rules ([`@spinajs/authz-rbac`](../authz-rbac/README.md)), ABAC handles policies ([`@spinajs/authz-abac`](../authz-abac/README.md)). [`@spinajs/authz-http-admin`](../authz-http-admin/README.md) serves it over HTTP.

## How it works

`DefaultAuthzAdmin.execute(actor, commands, opts)` (the sugar methods run one command through it):

1. **Setup.** On its first call it resolves the domain's `AuthzService`, the `AdminGuard` named by `authz.admin.guard.service`, the `AuthzAdminBackend` named by `authz.admin.backend` and the `authz.admin` keys, and keeps them; a setup that fails is retried on the next call. It publishes to, audits with and dates by the bus, audit and clock the domain's service booted with ([Domains](05-domains.md#services-and-extension-points)), so a later registration or config change does not reach it. With no guard configured every call throws `AuthzConfigError`: it fails closed.
2. **Batch.** A batch longer than `authz.admin.maxBatch` fails with `invalid_batch`. Each command is deep-copied and frozen, so the command checked is the command applied, audited and evented. The [`authz.admin.batch` hook](15-action-hooks.md#admin-commands) runs next, before any command is validated; a refusal fails the batch with `hook:<code>`.
3. **Idempotency.** With `idempotencyKey`, a batch the backend already committed under `(domain, actor, key)` within 24 hours returns its stored results, unchanged.
4. **Phase A, outside the transaction.** For each command: the `AuthzWriteHandler` of its kind runs `validate()`, then the handler's `permission()` names the permission and resource. `authz.admin.permissions` may map it to another permission. The actor must be allowed **unconditionally** and **fresh** (no cache), else `forbidden`. Then the [`authz.admin.command` hooks](15-action-hooks.md#admin-commands) run: your product rules, then the built-in `ListSupportHook`, which runs the `ListSupportGuard`s on a `policy.put` or `rule.put`. A command a hook changed goes through `validate()` and the permission check again.
5. **Policy write guards.** Every registered [`PolicyWriteGuard`](#policy-write-guards) sees the whole batch once, after every command passed phase A and before the transaction; a dry run reaches them too. A refusal fails the batch at the command it names, before anything is applied. Without a registered guard nothing happens here.
6. **Phase B, one transaction.** For each command (the one the hook left) the guard runs (`SYSTEM` skips it), then the handler's `apply()`. The guard sees the batch's own earlier writes. Then the backend bumps the domain's version and, with a key, stores the results. When a policy write guard judged the batch, the transaction first reads the domain's version again and fails the batch with `conflict` if another batch committed since the guard pinned it.
7. **Failure.** The first `AuthzAdminFailure` rolls the batch back. The results list `ok: true, affected: 0` for the commands before it and the failure with its `code`, `message`, `field` and, for a policy write guard's refusal, `detail` at its index. Nothing is published. Any other error propagates.
8. **Dry run.** `dryRun: true` validates, guards and applies, then rolls back.
9. **After the commit.** It publishes one `AuthzChange` with the handlers' tags on the `ChangeBus` (caches drop their entries), sends the events to every `AuthzEventSink`, and writes one `admin` audit entry per command. Failures here are logged, never thrown: the batch is committed.

```mermaid
sequenceDiagram
  participant Caller as App / authz-http-admin
  participant Admin as AuthzAdmin
  participant Handler as AuthzWriteHandler
  participant Service as AuthzService
  participant Backend as AuthzAdminBackend
  participant Guard as AdminGuard
  participant Bus as ChangeBus
  participant Sinks as AuthzEventSink(s)
  Caller->>Admin: execute(actor, commands, { reason, idempotencyKey, dryRun })
  Admin->>Backend: recall(domain, actor, key)
  loop each command
    Admin->>Handler: validate()
    Admin->>Handler: permission()
    Admin->>Service: check({ actor, permission, resource, fresh: true })
    Admin->>Admin: authz.admin.command hooks (ListSupportHook last)
  end
  Admin->>Backend: transaction(domain, fn)
  loop each command
    Admin->>Guard: check(actor, command)
    Admin->>Handler: apply(command, ctx, tx)
  end
  Admin->>Backend: bumpVersion(), remember()
  Admin->>Bus: publish({ domain, tags, actor, at })
  Admin->>Sinks: publish(events)
  Admin-->>Caller: AuthzCommandResult[]
```

## Commands

The core declares the `scope.*` kinds. authz-rbac and authz-abac add theirs to `AuthzCommand` by module augmentation, and a model of your own can add more ([Writing a model with admin commands](#writing-a-model-with-admin-commands)).

| Kind | Handled by | Does |
| --- | --- | --- |
| `assignment.grant`, `assignment.revoke`, `assignment.revokeWhere`, `assignment.setTags`, `assignment.addTags`, `assignment.removeTags`, `assignment.setExpiry` | authz-rbac | Role assignments. |
| `set.addMember`, `set.removeMember` | authz-rbac | Members of subject sets (teams, groups). |
| `link.create`, `link.update`, `link.revoke` | authz-rbac | Share links. The token appears only in the command result, never in events, audit or the idempotency store. |
| `rule.put`, `rule.delete` | authz-rbac | Restrict, cap and threshold rules. |
| `policy.put`, `policy.delete` | authz-abac | ABAC policies. |
| `scope.setAttributes` | core `ScopeAttributeHandler` | Deep merge into a node's attributes; `null` removes a subtree. Validated against the type's schema. |
| `scope.replaceAttributes` | core `ScopeAttributeHandler` | Replaces a node's attributes. |
| `scope.forget` | core `ScopeForgetHandler` | Every model's data at one node (each `ScopeForgetter`), then its scope attributes. Data below the node needs one command per node. |

Sugar methods: `assign`, `revoke`, `createLink` (returns `{ link, token }`; a replayed key fails with `conflict`, because the token is shown once), `revokeLink`, `setTags`, `putRule`, `deleteRule`, `putPolicy`, `deletePolicy`, `setScopeAttributes`, `forgetScope`. Each throws `AuthzAdminFailure` instead of returning a failed result. `executeOrThrow(actor, commands, opts)` does the same for a whole batch: it runs `execute` and throws the first failed result as `AuthzAdminFailure` with its `code`, `message` and `field`, else returns the results. The RBAC and ABAC sugar is typed only where that model is imported; without it the parameters are `never`.

`list(actor, query)` reads for admin screens: `{ kind: 'assignments' | 'links' | 'rules' | 'policies' | 'attributes' | 'holders', scope?, ... }`, or any kind a registered `AuthzAdminReader` claims. It checks `authz:<kind>.read` at the query's scope (mapped by `authz.admin.permissions` under `list.<kind>`), pages by `{ limit, offset }` (`ADMIN_DEFAULT_PAGE`, exported: 50 rows from 0; at most 500) or, instead of `offset`, `{ limit, after }` with the `next` an earlier answer carried and asks the `AuthzAdminReader` of the kind. Items never carry a link token or its hash. A `holders` query needs a `scope` and a `permission`; the RBAC reader refuses a page limit above 100 with `invalid_query` ([Holders](13-holders.md)).

## Permissions

A command needs its handler's permission at the command's scope, allowed unconditionally:

| Command family | Default permission |
| --- | --- |
| `assignment.*`, `set.*` | `authz:assignments.manage` |
| `link.*` | `authz:links.manage` |
| `rule.*` | `authz:rules.manage` |
| `policy.*` | `authz:policies.manage` |
| `scope.setAttributes`, `scope.replaceAttributes` | `authz:scope.manage` |
| `scope.forget` | `authz:scope.forget` |
| `list` of `<kind>` | `authz:<kind>.read` |

The core registers none of these names. Declare them in `authz.permissions` and grant them, or map each command to your own permission with `authz.admin.permissions`: an exact kind before its family (`assignment.*`), and within an entry the scope type before `*`.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authz.admin.guard.service` | `string` | unset: every call fails | a registered `AdminGuard` class name | The guard. authz-rbac ships `DefaultAdminGuard` and sets it in its config. |
| `authz.admin.guard.privilegedPermission` | `string` | none | a permission name | Required unless both `preventSelfLockout` and `preventLastPrivilegedRemoval` are `false`. |
| `authz.admin.guard.protectSystemRole` | `boolean` | `true` | | Read by the guard. The four switches default to `true` in the core schema, which refuses `null` for each of them at boot. |
| `authz.admin.guard.preventEscalation` | `boolean` | `true` | | Read by the guard. |
| `authz.admin.guard.preventSelfLockout` | `boolean` | `true` | | Read by the guard. |
| `authz.admin.guard.preventLastPrivilegedRemoval` | `boolean` | `true` | | Read by the guard. |
| `authz.admin.backend` | `string` | `'MemoryAuthzAdminBackend'` | a registered `AuthzAdminBackend` class name | Where batches run. `DbAuthzAdminBackend` (authz-rbac) uses the database. |
| `authz.admin.maxBatch` | `integer` | `100` | `>= 1` | Most commands per batch. |
| `authz.admin.permissions` | `object` | `{}` | `{ [kind or 'family.*']: permission \| { [scopeType or '*']: permission } }` | Maps commands to the app's permissions. |

```ts
export default {
  authz: {
    permissions: { 'authz:assignments.manage': {}, 'grants:manage': {} },
    admin: {
      guard: { service: 'DefaultAdminGuard', privilegedPermission: 'users:update' },
      backend: 'DbAuthzAdminBackend',
      maxBatch: 100,
      permissions: { 'assignment.*': { project: 'grants:manage' } },
    },
  },
};
```

The guard's rules (escalation, self-lockout, last holder, system roles) and `keepHolders` are documented with `DefaultAdminGuard` in [the authz-rbac admin guard page](../authz-rbac/09-admin-guard.md).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `AuthzAdmin` | `AuthzAdmin`, `@PerChildInstance`: one per domain | `DefaultAuthzAdmin` | none | Reach a domain's with `(await domains.service(name)).admin()`. |
| `AuthzAdminBackend` | `AuthzAdminBackend`, chosen by name | `MemoryAuthzAdminBackend` (in memory, one transaction at a time) | `DbAuthzAdminBackend` in authz-rbac | Register a class and name it in `authz.admin.backend`. |
| `AdminGuard` | `AdminGuard`, chosen by name | none in the core | `DefaultAdminGuard` in authz-rbac | Register a class and name it in `authz.admin.guard.service`. |
| `AuthzWriteHandler` | `AuthzWriteHandler`, every registration; one per kind | `ScopeAttributeHandler`, `ScopeForgetHandler` | RBAC and ABAC handlers | A model that owns new data registers a handler for new kinds. Two handlers for one kind fail. |
| `ActionHook` on `authz.admin.command` | `ActionHook`, every registration | `ListSupportHook` (runs last) | your own | Product rules on commands: refuse with `ctx.refuse(code)`. |
| `AuthzEventSink` | `AuthzEventSink`, every registration | `LogAuthzEventSink` | your own | Forward events (`RoleAssigned`, `RoleRevoked`, `ScopeAttributesChanged`, `ScopeForgotten`, ...). Every registered sink runs. |
| `AuthzAdminReader` | `AuthzAdminReader`, every registration; one per query kind | `ScopeAttributeReader` (`attributes`) | RBAC and ABAC readers | Answers `list()` for its kinds. |
| `ScopeForgetter` | `ScopeForgetter`, every registration | none in the core | RBAC and ABAC forgetters | Deletes a model's data at a node inside the `scope.forget` transaction. |
| `ListSupportGuard` | `ListSupportGuard`, every registration | none in the core | RBAC (rules), ABAC (policies) | Refuses a `rule.put` or `policy.put` that would make a `list: true` permission depend on the row (`not_list_filterable`). `ListSupportHook` runs them. |
| `PolicyWriteGuard` | `PolicyWriteGuard`, every registration | none | your own | Judges the policy a whole batch would leave, before the transaction; refuses with `PolicyWriteRefused` ([Policy write guards](#policy-write-guards)). |
| `WritableScopeAttributeStore` | `WritableScopeAttributeStore`, the domain's registration | none | `DbScopeAttributeStore` (authz-orm), `MemoryScopeAttributeStore` | Register one instance under this token and `ScopeAttributeStore`. |

`forgetScopesInTx(container, scopes, tx, { actor, reason })` runs the `scope.forget` writes inside a transaction the caller owns, with no permission check, guard, version bump, publish or audit; authz-orm calls it when a resource row is deleted.

### Writing a handler

A handler gets the `AdminContext` that `AuthzAdmin` passes. These helpers keep handlers short:

| Helper | Use |
| --- | --- |
| `adminContainer(ctx)`, `adminActor(ctx)` | The domain container and the actor. |
| `requireAdminService(ctx, Token, who)` | Resolves a service from the domain container; throws `AuthzConfigError` naming `who` when the domain registers none. |
| `optionalAdminService(ctx, Token)` | The same, `undefined` when none is registered. |
| `readId`, `readRef`, `readScope`, `readNode`, `readPrincipal`, `readExpiry` | Copy a command field, or throw `AuthzAdminFailure` `invalid_command` naming the field. |
| `invalid(field, message)` | Builds that `invalid_command` failure. |

### Writing a model with admin commands

`AuthzCommand` and `AuthzAdminQuery` are open sets. Each is the union of an interface keyed by kind: `AuthzCommandMap` and `AuthzAdminQueryMap`. The core declares only `scope.setAttributes`, `scope.replaceAttributes`, `scope.forget` and the `attributes` query. authz-rbac and authz-abac add their kinds the same way a third-party model does, with module augmentation:

```ts
import { AuthzAdminFailure, AuthzWriteHandler, adminContainer, readScope } from '@spinajs/authz';
import type { AdminContext, AuthzCommand, AuthzEvent, AuthzTx, Permission, ResourceRef } from '@spinajs/authz';
import { Injectable } from '@spinajs/di';

export interface QuotaSetCommand {
  readonly kind: 'quota.set';
  readonly scope: ResourceRef;
  readonly limit: number;
}

declare module '@spinajs/authz' {
  interface AuthzCommandMap {
    'quota.set': QuotaSetCommand;
  }
}

@Injectable(AuthzWriteHandler)
export class QuotaHandler extends AuthzWriteHandler {
  readonly kinds = ['quota.set'] as const;

  async validate(c: AuthzCommand): Promise<void> {
    if (c.kind !== 'quota.set' || !Number.isInteger(c.limit) || c.limit < 0) throw new AuthzAdminFailure('invalid_command', 'limit must be a count', 'limit');
  }

  permission(c: AuthzCommand): { permission: Permission; resource: ResourceRef } {
    return { permission: 'app:quota.manage', resource: readScope((c as QuotaSetCommand).scope) };
  }

  async apply(c: AuthzCommand, ctx: AdminContext, tx: AuthzTx): Promise<{ affected: number; tags: readonly string[]; events: readonly AuthzEvent[] }> {
    const store = await adminContainer(ctx).resolve(QuotaStore);
    await store.set(c as QuotaSetCommand, tx);
    return { affected: 1, tags: [], events: [{ type: 'QuotaSet', data: { limit: (c as QuotaSetCommand).limit } } as AuthzEvent] };
  }
}
```

- The augmentation lives in a module that the package's public types import, as `authz-rbac/src/admin/commands.ts` is re-exported by `authz-rbac/src/contracts.ts`. Any file that imports the package then sees the new kinds.
- `AuthzCommandOf<'quota.set'>` is the shape, and `never` until a model declares the kind. The sugar methods of `AuthzAdmin` take `AuthzCommandFields<K>` and return `AuthzCommandRow<K>`, so `assign` and `createLink` are typed only where authz-rbac is imported. `putPolicy` and `deletePolicy` need authz-abac in the same way.
- A query works the same way: augment `AuthzAdminQueryMap` and register an `AuthzAdminReader` whose `kinds` lists it. `list()` accepts any kind a registered reader claims. The first-party kinds stay known without their reader and answer `not_found` instead of `invalid_query`.
- The guard, the `authz.admin.command` hooks, permission mapping (`authz.admin.permissions`), audit, events and idempotency treat the new kind like a built-in one. `DefaultAdminGuard` checks only the RBAC kinds, so it lets another model's commands through.
- For the HTTP admin routes, register an `AuthzCommandSchemaSource` that describes the kind; see [OpenAPI documentation](../authz-http-admin/06-openapi-documentation.md).

### Policy write guards

A `PolicyWriteGuard` judges the policy a batch would leave before anything is applied. Nothing registers one by default. Every guard registered along the domain's container lineage runs once per batch, after every command passed validation, its permission check and the `authz.admin.command` hooks, and before the transaction. An actor who may not write a command never reaches a guard, so a refusal tells nothing about the policy to someone who could not change it.

```ts
import { PolicyWriteGuard, PolicyWriteRefused } from '@spinajs/authz';
import type { AdminContext, AuthzCommand, PolicyWriteVerdict } from '@spinajs/authz';

export class NoPublicDeletes extends PolicyWriteGuard {
  async checkBatch(commands: readonly AuthzCommand[], ctx: AdminContext, pin: () => Promise<void>): Promise<PolicyWriteVerdict> {
    const index = commands.findIndex((c) => c.kind === 'policy.put');
    if (index < 0) return { judged: false, notes: [] }; // judges nothing: no pin, no read
    await pin(); // reads the domain's version and makes every model re-read its stores
    const verdict = await judge(commands, ctx); // compiles each model's IR with IRCompileContext.pending
    if (verdict.violated) throw new PolicyWriteRefused(index, 'AZV001', verdict.message, undefined, { counterexample: verdict.counterexample });
    return { judged: true, notes: verdict.unchecked.map((text) => ({ index, text })) };
  }
}
```

- **`pin()`** reads the domain's version (the counter `bumpVersion` increments) and calls `refresh()` on every model, so the guard judges what is committed at that version, not a snapshot this node loaded earlier. A second call in the same batch does nothing. A guard that answers `judged: true` must have called it, or the batch throws `AuthzConfigError`.
- **`judged: true`** means the answer rests on what was read at the pinned version, "this batch changes no policy" included. The transaction then reads the version again as its first statement. Batches of one domain run one at a time there (`DbAuthzAdminBackend` holds the row lock of `authz_version`, `MemoryAuthzAdminBackend` queues them), so an unchanged version means nothing committed in between. A changed one fails the batch with `conflict` (HTTP 409); send it again.
- **A refusal** is `PolicyWriteRefused(index, code, message, field?, detail?)`. The batch fails at that index with `{ code, message, field?, detail? }`; `detail` carries structured facts such as the assertion and its counterexample. The sugar methods (`putPolicy`, ...) throw an `AuthzAdminFailure` with the code, message and field, without `detail`: read it from `execute()`.
- **Notes.** What a guard did not or could not check comes back as `notes: string[]` on the ok result of the command a note names, or of the first command when the note has no index. A result without notes has no `notes` key.
- **The cost of `pin()`.** For ABAC, `refresh()` invalidates the loaded policies, so the model's `version()` moves and the host recompiles its routes and drops its L2 cache once per judged batch, a refused or dry-run one included. `AbacModel.refresh()` refuses inside an ORM transaction (`AuthzConfigError`): judge admin batches outside one.
- **The memory backend reads in place.** Memory stores write in place (see [Important behaviour](#important-behaviour)), so under `MemoryAuthzAdminBackend` `pin()` can read a write of a batch that then rolls back, which leaves the version as it was. The version check is exact on `DbAuthzAdminBackend`, where a read sees committed rows only.
- **A backend of your own** implements `readVersion(domain, tx?)`: the committed version, or with `tx` the one that transaction sees. It is abstract: a backend that cannot report its version cannot carry a judged batch.

A guard that compiles the policy "as if committed" passes the batch to every model's `toIR` in `IRCompileContext.pending` ([Writing a model](08-writing-a-model.md#compiling-pending-admin-commands)). What each command kind means for it:

| Kind | Changes what a model compiles? | What the models report |
| --- | --- | --- |
| `policy.put`, `policy.delete` | Yes: the ABAC policies | ABAC applies it. When the old or the new policy has a non-global `scope` or an `expiresAt`, ABAC also reports it unchecked ("policy scope and expiry"): both compile to an opaque term named by the policy id alone, so a wider scope compiles to the same IR. |
| `scope.forget` | Yes: it deletes the stored ABAC policies scoped at the node and the RBAC rules stored at it | ABAC applies it (drops those policies, also one an earlier command of the batch put there) and reports "policy scope and expiry" for what it dropped. RBAC reports it unchecked ("rules at the forgotten node"). The assignments, links, tuples and scope attributes it also deletes are data. |
| `rule.put`, `rule.delete` | Yes, but only as an opaque deny term | RBAC reports it unchecked ("rule writes"). |
| `assignment.*`, `set.*`, `link.*`, `tuple.write`, `tuple.delete`, `scope.setAttributes`, `scope.replaceAttributes` | No: who holds a role, set members, links, tuples and attributes are data the assertions quantify over | Nothing. |

What changes the compiled policy without a command is configuration (roles, the ReBAC schema, config policies): a deployment, judged by `authz:verify` in CI, not by a guard.

`@spinajs/authz-orm` ships one guard, `AssertionWriteGuard`. With `authz.verify.guardAdminWrites` on, it judges each batch against the app's `authz.assertions.js`: [The admin-write guard](../authz-verify/05-admin-write-guard.md).

### Product rules on commands: a before hook on `authz.admin.command`

```ts sample
import { Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';
import '@spinajs/authz-rbac';

/** Contractors get access for a limited time only. */
@Injectable(ActionHook)
export class ContractorExpiryRule extends ActionHook<'authz.admin.command'> {
  readonly actions: readonly ActionPattern[] = ['authz.admin.command'];

  before(ctx: BeforeContext<'authz.admin.command'>): void {
    const c = ctx.input.command;
    if (c.kind === 'assignment.grant' && c.role === 'contractor' && !c.expiresAt) ctx.refuse('expiry_required');
  }
}
```

The hook runs after the handler's `validate()` and the permission check. The batch then answers `{ ok: false, kind: 'assignment.grant', error: { code: 'hook:expiry_required', ... } }` and writes nothing.

### `AuthzEventSink`: custom implementation

No queue sink ships. An app that needs the events elsewhere registers its own:

```ts sample
import { Injectable, Singleton } from '@spinajs/di';
import { AuthzEventSink } from '@spinajs/authz';
import type { AuthzEvent } from '@spinajs/authz';

/** Sends every committed authz event to the security team's webhook. */
@Singleton()
@Injectable(AuthzEventSink)
export class WebhookAuthzEventSink extends AuthzEventSink {
  async publish(events: readonly AuthzEvent[]): Promise<void> {
    await fetch('https://hooks.example.com/authz-events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(events),
    });
  }
}
```

## Important behaviour

- **All or nothing.** A failed batch applies nothing, publishes nothing and reports the first failure with its index.
- **The actor's permission is checked fresh**, so an admin role revoked on another node is not honoured from a cache.
- **A conditional allow is not enough.** A command has no row to evaluate a residual against, so only `residual: TRUE` passes.
- **`SYSTEM` skips the guard** but not the permission check; `SYSTEM` is always allowed. It is audited.
- **Secrets never leave the result.** Keys matching `token`, `secret` or `password` are removed from events, audit entries and stored idempotent results.
- **The memory backend is per process.** `MemoryAuthzAdminBackend` keeps versions and idempotency keys in memory; memory stores write in place, so a reader outside the batch sees writes before the commit.
- **The version is bumped once per batch by the core**; handlers may bump it more. Do not rely on the count.

## Related

- [`@spinajs/authz-rbac`](../authz-rbac/README.md): assignment, set, link and rule commands, `DefaultAdminGuard`, `DbAuthzAdminBackend`.
- [`@spinajs/authz-abac`](../authz-abac/README.md): policy commands.
- [`@spinajs/authz-http-admin`](../authz-http-admin/README.md): `POST /authz/commands` and the REST routes over this service.
- [Action hooks](15-action-hooks.md): `authz.admin.batch` and `authz.admin.command`.
- [Caching and change propagation](06-caching-and-change-propagation.md): what happens after the commit.
- [Resource adapters and resolvers](09-adapters-and-resolvers.md#scope-attributes): scope attribute schemas.
