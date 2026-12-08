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
