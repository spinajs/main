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
