# Recording authz state

A replay rebuilds roles, grants and policies as they were when the decision was made. It can do so only for tables whose changes were recorded. Each store has an entry point that records its tables on the trail `authz-state` and teaches the replay to read them.

## Entry points

Import the entry points of the stores your application uses:

| Import | Records | From the package |
| --- | --- | --- |
| `@spinajs/authz-replay` | `authz_scope_attribute`, [relation columns](02-relation-columns.md) of resource models | `@spinajs/authz-orm` |
| `@spinajs/authz-replay/rbac` | `authz_assignment`, `authz_rule` | `@spinajs/authz-rbac` |
| `@spinajs/authz-replay/rebac` | `authz_rebac_tuple` | `@spinajs/authz-rebac` |
| `@spinajs/authz-replay/abac` | `authz_policy` | `@spinajs/authz-abac` |
| `@spinajs/authz-replay/fs` | `fs_acl` | `@spinajs/authz-fs` |

The last four packages are optional peers: install the ones you import. A store that is not a database store, such as a memory store, records nothing, and a decision that read it is `unreplayable`. Policies and roles in the configuration need no entry point: they are part of the [policy version](../authz-orm/09-policy-versions.md).

The recording starts at the first boot of an application with the import. An older decision is `unreplayable`.

## Refuse unrecorded writes

A process without the import writes changes the history never sees. List the tables in `db.WriteCapture.Required`, in the configuration every process shares. Such a process then fails with `WriteCaptureRequired` on its first write:

```ts sample
import '@spinajs/authz-replay';
import '@spinajs/authz-replay/abac';
import '@spinajs/authz-replay/fs';
import '@spinajs/authz-replay/rbac';
import '@spinajs/authz-replay/rebac';

// config/db.ts: list only the tables of the entry points you import
export default {
  db: {
    WriteCapture: {
      Required: ['authz_scope_attribute', 'authz_assignment', 'authz_rule', 'authz_rebac_tuple', 'authz_policy', 'fs_acl'],
    },
  },
};
```

- **One list for the whole application.** A later configuration source replaces the array, it does not add to it. The tables of the first list then leave the check without a message.
- **No resource tables.** The tables of `@AccessResource` models have [a check of their own](02-relation-columns.md#refuse-unrecorded-writes).
- **Check it once.** Start a process with this configuration and without the imports, and write to one of the tables. It must fail.
- **Raw SQL is not checked.** It is neither recorded nor refused. The check does refuse a truncate and a builder without a model.

More on the check: [Write capture](../orm/25-write-capture.md).

## What a replay makes of each store

| Store | Good to know |
| --- | --- |
| Roles | Assignments replay in full |
| Stored rules | A rule that could match the permission makes the decision `unreplayable` |
| Tuples | Replay in full |
| Stored policies | Replay as the table was; a decision of a process that had not loaded a change yet can be `divergent` |
| File ACLs | A grant with `on` makes the decision `unreplayable` |
| Scope attributes | Checked when the decision captured its inputs (`authz.decisionLog.captureInputs`) |

The full list of limits is in [What it cannot prove](../authz-orm/10-decision-replay.md#what-it-cannot-prove).

## Scope attributes

Write attributes through `DbScopeAttributeStore` only. Each leaf is one row, and its id is `scopeAttributeId(type, id, path)`. The history of a leaf is read by that id:

```ts sample
import { ScopeAttributeRecord, scopeAttributeId } from '@spinajs/authz-orm';
import { historyOf } from '@spinajs/orm-history';

export async function levelHistory(orgId: string) {
  return historyOf(ScopeAttributeRecord).of(scopeAttributeId('org', orgId, 'level'));
}
```

A replaced leaf is a delete and an insert of the same id, not an update.

## File ACLs

The history of `fs_acl` is written on the connection of that table, the alias `authz-fs-acl`. When it is not the `authz` connection, the migrations of the entry point create the trail and coverage tables there. Do not write migrations of your own for them.

Run `npx spinajs migrate-up` before you start the release that has the import. By default a start with pending migrations stops and names them. With `db.MigrationCheck` set to `warn` or `off` the application starts, and every ACL write fails with `AuditWriteFailed`. A file operation that updates ACLs afterwards, such as an upload, has then stored the file already.

Every replay reads the ACL changes since the decision, for any resource. Raise `replay.domains.authz.maxChanges` when older decisions end in `history-budget`.

## A store of your own

A store kept in one table reaches the replay in two steps. Track its model with `registerReplayState(Model, AUTHZ_STATE_HISTORY)`, then register a row part for its kind:

```ts
@Injectable(RowContributors)
class TupleRowContributor extends RowContributors {
  readonly kind = 'tuple' as const;
  readonly layout = oneEntity('tuple', 'authz_rebac_tuple');
}
```

A kind has one part: a second one throws `AuthzConfigError`. A part of this package is a full example: `packages/authz-replay/src/rebac`.

## Related

- [Relation columns](02-relation-columns.md)
- [Coverage](../orm-history/05-coverage.md): from when on a table counts as recorded.
