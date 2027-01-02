# @spinajs/authz-replay

Replays logged authorization decisions over the row history of authz state, through `@spinajs/replay`.

```ts
import '@spinajs/authz-replay';
```

Importing the package registers:

- `DecisionRecordingSource`: the rows of `authz_decision_log` as recordings of the domain `authz`. A row that does not read back as a record is reported as unreplayable (`input: 'record'`).
- `PolicyArtifactSource`: the policy IR stored in `authz_policy_version`, artifact kind `authz-policy`.
- Two migrations on the authz connection (`db.Aliases.authz`): `AuthzStateTrail_2026_11_25_01_00_00` creates the table of the `authz-state` trail, `AuthzStateCoverage_2026_11_25_01_00_01` creates `history_coverage` there when that connection is not the default one and has no such table yet. Run `npx spinajs migrate-up` before the first boot. Do not add a coverage migration of your own for the authz connection afterwards; one that is applied already is left alone, and `migrate-down` of this package's drops the table either way; the same holds for the trail table, which another trail (the `fs_acl` state trail) can share.

The package configuration declares the trail; an application's own entry wins:

```ts
audit: { trails: { 'authz-state': { table: 'authz_state_history', connection: 'authz', retentionDays: 400 } } }
```

Change `table`, `connection` and `retentionDays` only. A replay needs whole row images read from the trail's own table: do not give this trail `omit`, `mask` or `hash` paths, a `sink` or an archive. A decision older than what the trail still holds (`retentionDays`) is reported `unreplayable`.

The limits of a replay are those of `@spinajs/replay`: `replay.*`, overridden per domain under `replay.domains.authz.*`.

## Store subpaths

A store's rows reach the replay through a row part registered under `RowContributors`, `RowSplicers` or `RowAttributeContributors`, one per authz kind. Each part declares its `layout`: the tables whose row events are its kind's changes, and how a replay key names a row. A kind kept in one table uses `oneEntity`:

```ts
registerReplayState(TupleRecord, AUTHZ_STATE_HISTORY);   // @spinajs/replay-orm

@Injectable(RowContributors)
class TupleRowContributor extends RowContributors {
  readonly kind = 'tuple' as const;
  readonly layout = oneEntity('tuple', 'authz_rebac_tuple');
}
```

The change reader of a replay comes from `AuthzChangeReaders` (`TrailChangeReaders`: the trails of the models registered with `registerReplayState`, through `@spinajs/replay-orm`).

## Scope attributes

The index import also tracks `authz_scope_attribute`, the table of `DbScopeAttributeStore`, on the `authz-state` trail
in full mode, and registers `ScopeAttributeRowContributor`, which reads the attributes a decision captured
(`authz.decisionLog.captureInputs`) back at the decision's instant. Every leaf row is keyed by its `id`
(`scopeAttributeId(type, id, path)` of `@spinajs/authz-orm`; run migration `AuthzScopeAttributeKey_2026_11_25_00_00_00`
first), and so is every event of it on the trail:

```ts
import { ScopeAttributeRecord, scopeAttributeId } from '@spinajs/authz-orm';
import { historyOf } from '@spinajs/orm-history';

await historyOf(ScopeAttributeRecord).of(scopeAttributeId('org', 'o1', 'level'));
```

A replaced leaf is a delete event and an insert event of one `id`, never an update. A replay report names an attribute
read by that `id` (`reads[].key`), where lane L's removed replay named it by its changelog key; the
divergence of a leaf keeps the name `<scope>#<path>`. Every leaf of a captured node is one key of the replay: a node with
more leaves than `replay.domains.authz.maxKeys` (default 5,000) is `unreplayable` with the missing input
`history-budget`.

Import the package in every process that writes attributes. A leaf written by a process without it has no event, and
a replay reads a leaf without events as unchanged since before the decision. To have such a write refused, add
`authz_scope_attribute` to `db.WriteCapture.Required`:

```ts
export default { db: { WriteCapture: { Required: ['authz_scope_attribute' /* , your other tables */] } } };
```

`db.WriteCapture.Required` is one list for the whole application. Add the table to the list you already have, in one
configuration source: a second source that sets the key replaces the list of the first, and its tables then leave the
check without a word. A builder without a model and a truncate of a listed table are refused with
`WriteCaptureRequired`; raw SQL is neither recorded nor refused.

Write attribute rows through `DbScopeAttributeStore` only. A row whose `id` is not `scopeAttributeId(type, id, path)`
has its events under that other id, where a replay does not look. Do not `mask`, `hash` or `omit` columns of this table
in the `authz-state` trail entry: a masked `value_json` turns every read of the leaf into a gap, and a masked
`scope_type`, `scope_id` or `path` hides the leaf's changes from the node they belong to. A divergence prints the
captured and the stored value in clear (`recorded`, `replayed`), as the decision log's captured inputs hold them.

If `db.WriteCapture.MaxRows` is set, a `forget` of a node and a write that sets or replaces many leaves count every
row they reach: above the limit the call is refused with `WriteCaptureLimitExceeded`.

## Replaying a decision

`AuthzReplayer` (registered for the domain `authz`) runs the replay of `@spinajs/authz-ir` over the row history of the registered parts; `ReplayService.replay('authz', id)` answers the generic report. `AuthzDecisionReplay` answers the `DecisionReplay` port of `@spinajs/authz` with its report, its `DecisionReplayBusy` and its `ReplayInTransaction`:

```ts
const replay = await DI.resolve(DecisionReplay);
const report = await replay.replay(decisionId);
```

Importing the package registers it as the `DecisionReplay`; build it through the container, since it takes the replay service, the row parts, the change reader, the policy hash and the `replay.*` limits from the container it was resolved in. The key budget of the row parts (`maxKeys`) is the exception: it is read from the root container. See [Switching decision replay to the trail](#switching-decision-replay-to-the-trail).

A replay stopped at `timeoutMs` is reported `unreplayable` with the missing input `timeout`. Its `reads` are empty and its `limits.changes` and `limits.keys` are 0: the report is rebuilt after the stop and does not say what had been read. Rows the replay cannot read where it runs (a tenant model outside its tenant) are reported the same way, with the missing input `state`.

A change is placed by the instant of its statement: a write transaction open longer than `clockSkewMs + commitLagMs` (6 s by default) plus the decision's own duration can be counted on the wrong side of the decision. Raise `replay.domains.authz.commitLagMs` when writes to authz or resource tables run in long transactions.

## ReBAC tuples: `@spinajs/authz-replay/rebac`

```ts
import '@spinajs/authz-replay';
import '@spinajs/authz-replay/rebac';
```

The subpath records `authz_rebac_tuple` on the `authz-state` trail in full mode and registers `TupleRowContributor`, the row part of the `tuple` kind: a decision that read tuples replays from the trail. Install `@spinajs/authz-rebac` with it; it is an optional peer of this package.

Every write of `DbTupleStore` is a model write of `TupleRecord`, so the table can be listed among the tables that must be observed. A process that loads this configuration without the import then fails on its first tuple write instead of writing unrecorded:

```ts
export default { db: { WriteCapture: { Required: ['authz_rebac_tuple'] } } };
```

`db.WriteCapture.Required` is one list for the whole application. Add `authz_rebac_tuple` to the list you already have, in one configuration source: a second source that sets the key replaces the list of the first, and the tables of the first then leave the check without a word. Your own code that writes the table through a builder without a model, the ORM's bulk helpers or `TupleRecord.truncate()` is refused too; raw SQL is neither recorded nor refused, and a replay then answers from a state that is not the one at the decision's instant.

Each statement of the store is one capture of its rows, and the store keeps every statement within `db.WriteCapture.MaxRows` when you set it, so the limit never refuses a tuple write.

A replay that reads one relation holding more current tuples than `replay.maxKeys` (or `replay.domains.authz.maxKeys`), or more objects of one subject in a relation, is `unreplayable` with `history-budget`. The read of the current tuples fetches at most one row past that budget.

The tests of each store subpath run in a mocha process of their own (`.mocharc.stores.json`): a subpath registers its row part for the whole process. The `fs` tests have a process of their own again (`.mocharc.fs.json`): once its row part is registered, every replay in the process reads `fs_acl`, which the apps of the other store tests do not configure.

## ABAC policies: `@spinajs/authz-replay/abac`

```ts
import '@spinajs/authz-replay';
import '@spinajs/authz-replay/abac';
```

The subpath records `authz_policy` (`PolicyRecord` of `@spinajs/authz-abac`) on the `authz-state` trail in full mode and registers `PolicyRowSplicer`, the row part of the `policy` kind: a decision that read the stored policies of `DbPolicyStore` replays them as they were at its instant. Install `@spinajs/authz-abac` with it; it is an optional peer of this package. Policies of other stores (config, memory) keep no history: a decision that read them is `unreplayable` on their placeholder.

Every write of `DbPolicyStore` is a model write of `PolicyRecord`, so `authz_policy` can be added to the tables that must be observed. `db.WriteCapture.Required` is one list: add the name to the list your application already has, in the one configuration source that sets it. A second source that sets the key replaces the whole list, and the tables of the first are no longer checked. A builder without a model and `PolicyRecord.truncate()` on a listed table are refused too; raw SQL still writes the table unrecorded. The replay names such a change as a gap only when the trail holds an earlier event of the row; a row the trail never saw is taken as it stands now.

```ts
export default { db: { WriteCapture: { Required: [/* the tables listed already, */ 'authz_policy'] } } };
```

`DbPolicyStore.put` replaces a policy by a delete and an insert inside the admin transaction, so a replacement is two events of the policy's id a few milliseconds apart, and two changes against `replay.maxChanges`. No decision saw the table between the two statements. A decision taken closer to them than the ambiguity window reads the policy as a gap, as it does for any change that close; keep `replay.commitLagMs` above the longest admin transaction, as for every store. A replay that reads a store holding more policies than `replay.maxKeys` (or `replay.domains.authz.maxKeys`) is `unreplayable` with `history-budget`, and the read of the current rows fetches at most one row past that budget; one whose current row no longer parses makes the whole store a gap (`policy:db`).

What replays. The stored policies are rebuilt from the table as it was at the decision's instant, not from the set the deciding process held in memory: the ABAC model reloads its database policies when a change is announced to it, so a decision of a process that had not reloaded yet can replay as `divergent`. A policy's `when` is evaluated with what the decision record holds: `env.now` is the decision's own instant; other `env.*` values, `scope.*` and principal attributes only when `authz.decisionLog.captureInputs` logged them; `resource.*` and application condition functions never. A policy with an `expiresAt` or a scope other than `$global` is an unknown term. A decision whose outcome depends on one of these is `unreplayable`, never `faithful`: nothing is read again from a live source. List decisions (no resource id) are not replayed.

## Relation columns of `@AccessResource` models

When a process resolves its ORM, the package registers the relation columns of every `@AccessResource` model for row history: `@Parent`, `@Owner` and `@Relation` columns and their type columns, on the trail `authz-state`, in column mode, so no other column is copied and an update that writes none of them records nothing. No authz domain has to boot: a queue worker, a seed or a CLI command that imports the package records its writes like the web process. The coverage of each table starts at the first boot of an application's ORM after the upgrade (see "Reading them back").

```ts
@AccessResource('doc')                          // recorded: the relation columns, from the process's ORM boot on
@AccessResource('draft', { changelog: false })  // not recorded: its relations replay as a gap
```

- A model made a resource after the ORM was resolved (`registerAccessResource()` in a module imported later) is registered when its first write is built, and that write is recorded. Import the module that registers a model as a resource in every process that writes it: a process that never imports it neither records nor checks those writes, so they are missing from a trail that the coverage recorded by other processes calls complete.
- A migration tool's boot (`npx spinajs migrate-up`) registers the models too, so a migration that writes resource rows through a model is recorded; such a migration fails while the trail table `authz_state_history` does not exist yet. It records no coverage.
- An application that resolves its ORM in a child container is not seen (the package listens on, and reads the ORM from, the root container): its resource writes are not recorded. Resolve the ORM in the root container.
- A model the application tracks itself (`@History()`, `registerHistory`, an `audit.data.rules` entry) stays on its trail and is read there as the trail `history`; a relation column that history excludes or masks replays as a gap. A model on another trail replays as a gap.
- Not recorded, and replayed as a gap that names the cause: a key `@Uuid()` stores as bytes, a composite key, a model without a table. Two resource types on one table are refused by `@spinajs/authz-orm`. Two classes of one type on one table are not recorded, and replay reads them as a gap, because replay reads one model per table. `@History(false)` on a resource model does not stop the registration, but its coverage then restarts at every process boot: remove it, or use `changelog: false`.
- Import the package in every process that writes `@AccessResource` rows, and set `authz.orm.requireHistory: true` in the configuration every process shares: a process that writes them without the package is then refused with `UnrecordedResourceWrite` instead of leaving changes the trail never sees, and in every process a write of a resource table past its model (a builder without a model, `Model.truncate()`) is refused too, because no history can record it. With the key on, a model the application tracks itself counts only when its history records every relation and type column: one whose history leaves out, excludes or masks such a column is refused. `db.WriteCapture.Required` cannot catch it for these tables. The package does not set the key itself: it would be on only where the history is recorded already. The key is off by default, and raw SQL is not checked.
- Do not add resource tables to `db.WriteCapture.Required`. It is one list in one configuration source (a later source replaces the array), for tables recorded as whole rows; a resource table is recorded in column mode, so the check would refuse every update of it that writes no relation column. It refuses a builder without a model and a truncate of a listed table too. For a resource table, `authz.orm.requireHistory` (`@spinajs/authz-orm`) refuses both, along with a write of a process that does not record it. Raw SQL on a resource table is neither recorded nor refused, and a replay then reads the row's relations from a state that is not the one at the decision's instant.
- An insert whose keys the connection does not report (a multi-row insert on MSSQL, an insert builder made without `ModelBase.insert`) records a `lost` marker and restarts the coverage of its table; with `audit.data.onUnknownKeys: 'throw'` it fails instead.
- An update that writes the primary key of a recorded model fails (`HistoryWriteError`): delete and insert the row.
- `Model.history().forget(id)` on a recorded model removes the images of that row's events; every decision older than those events then replays its column reads as gaps.
- A relation list's `sync()` and `reparent()` write through the model, so their changes are recorded.

### Reading them back

`ResourceColumnContributor` is the row part of the `column` kind. A replay key names a row, `<table>/<row id>`, and every relation column of the row shares it; a read takes its own column from each recorded change of the row, also from one that changed another column, so a write past the history (raw SQL) shows as a gap (`a write outside the changelog`) on a forward read of a row whose earlier change is recorded. A row with no recorded change, or a reverse read, cannot see such a write: see the raw SQL item above.

```ts
{ kind: 'column', key: 'docs/7', origin: 'history', seq: 412 }
```

A read is a gap, never an absent relation, when the history cannot vouch for it: the type is not registered in this process (its ORM is not resolved), a column is not recorded, an event lacks a column this process declares (a node of an older deploy), a value is no id, or the row was forgotten.

Only a process that records the writes records coverage: one whose ORM boots as an application's (a server, a worker). A process whose ORM a migration tool booted (`spinajs authz:replay`, which only reads, or `npx spinajs migrate-up`) records none, also for a model it first meets at a read and also when an authz domain boots in it (`@spinajs/configuration-db-source` boots the root domain in a process without an HTTP server once `@spinajs/configuration-http` guards its table), so a resource table no application has recorded reads as a gap (`the column history starts nowhere (not covered)`) until an application's boot records it.
## RBAC assignments and rules: `@spinajs/authz-replay/rbac`

```ts
import '@spinajs/authz-replay';
import '@spinajs/authz-replay/rbac';
```

The subpath records `authz_assignment` and `authz_rule` (`AssignmentRecord` and `RuleRecord` of `@spinajs/authz-rbac`) on the `authz-state` trail in full mode and registers two row parts: `AssignmentRowContributor` rebuilds the role relations `role__<role>` at a decision's instant, `RuleRowSplicer` splices the stored rules of `DbRuleStore` that were in force then. Install `@spinajs/authz-rbac` with it; it is an optional peer of this package. `authz_rule_subject`, `authz_subject_membership`, `authz_link` and `authz_version` are not recorded: no replay verdict reads them.

Every write of `DbAssignmentStore` and `DbRuleStore` to the two tables is a model write, so both can be added to the tables that must be observed. `db.WriteCapture.Required` is one list for the whole application. Add `authz_assignment` and `authz_rule` to the list you already have, in one configuration source: a second source that sets the key replaces the list of the first, and the tables of the first then leave the check without a word. With both on the list, a process that loads the configuration without this import fails on its first assignment or rule write instead of writing behind the trail's back. Your own code that writes either table through a builder without a model, `AssignmentRecord.truncate()` or `RuleRecord.truncate()` is refused too; raw SQL is neither recorded nor refused, and a replay then answers from a state that is not the one at the decision's instant.

```ts
export default { db: { WriteCapture: { Required: [/* the tables listed already, */ 'authz_assignment', 'authz_rule'] } } };
```

A stored rule cannot be expressed in the policy IR: a rule that can match the permission at the decision's instant stays an opaque term, so the decision is `unreplayable`, never `faithful`; a rule that cannot match it (another resource type, a threshold of other permissions) drops out. A decision logged under a policy compiled before role relations were named `role__<role>` replays as `unreplayable`: its relation `editor` is read as a gap, never as an empty set. An application's own in-place update that moves a grant (another role, scope or subject on the same assignment id) makes every assignment read of a replay that scans it a gap.

A replay that reads one role relation holding more current assignments than `replay.maxKeys` (or `replay.domains.authz.maxKeys`), or a rule store holding more rules, is `unreplayable` with `history-budget`; the read of the current rows fetches at most one row past that budget.

A stored rule saved again with the same values and the keys of a nested object in another order records no event, and replay compares the rule's JSON by value, so the rule reads as it was: nothing to do.

Every write of `DbAssignmentStore` and `DbRuleStore` is a model statement, so each changed row is one event: a grant, a tag or expiry change, a revoke, a rule put that changes the rule, a rule delete. A put of an unchanged rule records nothing; neither does `forgetScope` narrowing another rule's `allow` list, which changes `authz_rule_subject` only. So the `definition` of a rule's history entry may list `allow` entries the store no longer honours: the store reads a rule through its subject rows, and replay never evaluates a rule (one that can match the permission makes the decision `unreplayable`).

Each statement of the two stores is one capture of its rows, and the stores keep every delete within `db.WriteCapture.MaxRows` when you set it (500 rows a statement, or the limit when it is lower), so the limit never refuses an assignment or rule write.
## File ACLs: `@spinajs/authz-replay/fs`

```ts
import '@spinajs/authz-replay';
import '@spinajs/authz-replay/fs';
```

The subpath records `fs_acl`, the rows of `FsAclRecord` (`@spinajs/authz-fs`, an optional peer of this package), on the `authz-state` trail in full mode: every grant, revoke, owner stamp, delete and move is an event of the row's id, read with `historyOf(FsAclRecord)`. The table can then be listed among the tables that must be observed:

```ts
export default { db: { WriteCapture: { Required: ['fs_acl'] } } };
```

`db.WriteCapture.Required` is one list for the whole application. Add `fs_acl` to the list you already have, in one configuration source: a second source that sets the key replaces the list of the first, and the tables of the first then leave the check without a word. A builder without a model and `FsAclRecord.truncate()` on a listed table are refused too; raw SQL is neither recorded nor refused. A process that writes file ACLs without this import writes them unrecorded unless the list names `fs_acl`; with it, that process fails on its first ACL write.

History events are written in the ACL write's transaction, on the connection of `fs_acl` (the alias `authz-fs-acl`). `FsAclStateTrail_2026_11_25_02_00_00` and `FsAclStateCoverage_2026_11_25_02_00_01` create the trail table and `history_coverage` there when that connection is not the authz one (or the default one, for the coverage) and does not hold the table yet. Do not add a migration of your own for these two tables on that connection.

Upgrade order: run `npx spinajs migrate-up`, then start the release that has the import. With `db.MigrationCheck: 'fail'` (the default) a boot before that stops and names the pending migrations. With the check off, every ACL write fails with `AuditWriteFailed` (`... in authz_state_history on connection "<name>" failed; is the table migrated there`) and changes nothing; a file operation that updates ACL rows afterwards (an upload with owner stamping, a move, a delete) has then changed the file and fails. During a rolling deploy the nodes of the old release write `fs_acl` unrecorded: stop them first if the history must be complete from its first instant.

Pointing `db.Aliases['authz-fs-acl']` at another connection later: `migrate-up` creates both tables there, and the history written so far stays on the old connection, where `historyOf(FsAclRecord)` no longer reads it. If the alias may ever point back, delete the `fs_acl` row of `history_coverage` on the old connection when you move: it would otherwise claim the time spent elsewhere. Rolling these migrations back drops both tables on that connection with every event in them.

The trail must stay a table trail without payload masks: with another `store`, or with `omit`, `mask` or `hash` paths on `audit.trails['authz-state']`, the rows are still recorded but replay treats `fs_acl` as not covered.

The subpath also registers the row part of `fs_acl` (kind `acl`): a replay reads the rows of a file decision's path, its parent directories and the filesystem root as they were at the decision's instant, so a decision an ACL row allowed replays `faithful`. A decision whose relation grant carries `on` replays `unreplayable`: the policy IR keeps `on` an opaque term. A row that was moved or renamed since is read where it was at the decision's instant. Finding where such a row is now reads the rows of each path its last change names and of that path's parent directories, one read per path level, for at most `replay.maxKeys` rows. These reads are not counted against `maxChanges`; a path whose chain holds more than `replay.maxKeys` rows makes the decision `unreplayable`. A role assigned at a filesystem or a directory is read for the files under it: the subpath derives the parent of a file or a directory from its path, with no history, so such decisions replay `faithful`, denies included. A file or directory seven or more directory levels below its filesystem is past the replay's `maxDepth` (8 by default): its role decisions replay `unreplayable`. ACL rows carry no tenant: in a tenant application the replay reads the rows of every tenant for the path. A decision logged under a policy compiled before the IR named these relations keeps that policy's verdict.

Every replay then scans the `fs_acl` changes since the decision, whatever its resource (owner stamping writes one per created file); raise `replay.maxChanges` (or `replay.domains.authz.maxChanges`) if older decisions run into `history-budget`.

File ACL rows are not per tenant: one tenant's row answers for the same path in every tenant, and the events of every tenant are one entity of the trail, with the application's paths. A provider whose paths are per scope (`ScopedPaths`, such as a tenant provider of `@spinajs/tenancy/fs`) is refused for file ACLs, so `fs_acl` holds no row for it.

## Switching decision replay to the trail

Importing the package registers `AuthzDecisionReplay` as the `DecisionReplay` of `@spinajs/authz`, so the route `GET /authz/decisions/:id/explain` replays from the `authz-state` trail.

Import the package and the subpaths of the stores you use in **every process that writes authz state or `@AccessResource` rows**, workers and job runners included. A process without them writes changes the trail never sees while the coverage another process recorded says the history is complete, and a replay then takes such a change for the state at the decision. The list below makes that a failure for the store tables. For the tables of `@AccessResource` models set `authz.orm.requireHistory: true` in the configuration every process shares: `@spinajs/authz-orm` then refuses a resource write that no history observer took.

```ts
import '@spinajs/authz-replay';          // decision recordings, policy artifacts, relation columns, scope attributes
import '@spinajs/authz-replay/rebac';    // tuples
import '@spinajs/authz-replay/rbac';     // assignments, stored rules
import '@spinajs/authz-replay/abac';     // stored policies
import '@spinajs/authz-replay/fs';       // file ACLs, with @spinajs/authz-fs

export default {
  db: {
    // a process that loads this config without the imports above fails on its first write to one of these tables
    WriteCapture: { Required: ['authz_rebac_tuple', 'authz_assignment', 'authz_rule', 'authz_policy', 'fs_acl', 'authz_scope_attribute'] },
  },
  replay: { domains: { authz: { maxChanges: 50000, concurrency: 2 } } },
};
```

List only the tables of the subpaths the process imports: `authz_rebac_tuple` with `/rebac`, `authz_assignment` and `authz_rule` with `/rbac`, `authz_policy` with `/abac`, `fs_acl` with `/fs`, `authz_scope_attribute` with the index. The tables of `@AccessResource` models are tracked by column, not in full, and never belong on the list; neither do `authz_subject_membership` and `authz_rule_subject`, which are not tracked.

Write the list **once, in one configuration source**. It is an ordinary array: a later source (an environment file, a package's own configuration) replaces it whole, it does not add to it. The store subpaths' own sections above name their tables; this is the list to copy. A misspelt section (`db.WriteCaptur`) is not refused by anything: check once that the list is in force by starting a process with this configuration and without the imports and writing to one of the tables; it must fail with `WriteCaptureRequired`.

Keep `authz-state` a table trail: no `omit`, `mask` or `hash` paths over the event payload and no shipping store. With either, the trail vouches for nothing and every replay is `unreplayable`.

What differs from lane L's replay:

- The limits are `replay.domains.authz.*` (over `replay.*`); `authz.replay.*` is no longer read by the route. The busy message still names `authz.replay.concurrency`. Move `clockSkewMs` and `commitLagMs` before you deploy this version if you raised them: they set the window in which a change counts as ambiguous, and the defaults (1 s and 5 s) are narrower than a raised value, so a change your window called ambiguous would be read as known.
- The trail answers `unreplayable` in some cases where lane L answered: a row whose `expires_at` is no datetime, a forgotten row among the rows a read considers, a resource model that is `@Tenant` where its rows cannot be read in the scope of the replay.
- A read's `seq` is the trail's, `limits.changes` counts trail events, and the instant in a coverage reason is when the trail's coverage began or moved.
- A scope attribute read is keyed by the row `id` (`scopeAttributeId`), not by the changelog's hash.
- A replay that runs past `timeoutMs` reports no reads; a change the history holds without an image (after `forget`) is a gap.
- `spinajs authz:replay <decisionId>` is a command of this package, with lane L's flags, output and exit codes. A CLI process loads only command files: the command imports this package when it runs, before the ORM boots, and the store subpaths and `@AccessResource` models only when a file of the application's `system.dirs.cli` imports them.
