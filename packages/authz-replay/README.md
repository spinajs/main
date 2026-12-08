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

## Replaying a decision

`AuthzReplayer` (registered for the domain `authz`) runs the replay of `@spinajs/authz-ir` over the row history of the registered parts; `ReplayService.replay('authz', id)` answers the generic report. `AuthzDecisionReplay` answers the `DecisionReplay` port of `@spinajs/authz` with its report, its `ReplayBusy` and its `ReplayInTransaction`:

```ts
const report = await new AuthzDecisionReplay().replay(decisionId);
```

It is not the registered `DecisionReplay` yet: `DbDecisionReplay` of `@spinajs/authz-orm/replay` serves the route and the command until the dual run of both stacks.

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

The tests of each store subpath run in a mocha process of their own (`.mocharc.stores.json`): a subpath registers its row part for the whole process.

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
- Import the package in every process that writes `@AccessResource` rows, and set `authz.orm.requireHistory: true` in the configuration every process shares: a process that writes them without the package is then refused with `UnrecordedResourceWrite` instead of leaving changes the trail never sees, and in every process a write of a resource table past its model (a builder without a model, `insertChunked`, `deleteChunked`, `purgeBatch`, `Model.truncate()`) is refused too, because no history can record it. With the key on, a model the application tracks itself counts only when its history records every relation and type column: one whose history leaves out, excludes or masks such a column is refused. `db.WriteCapture.Required` cannot catch it for these tables. The package does not set the key itself: it would be on only where the history is recorded already. The key is off by default, and raw SQL is not checked.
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
