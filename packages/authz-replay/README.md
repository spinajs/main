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
