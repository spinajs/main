# Decision replay

A logged decision can be replayed: the authz state and the policy are rebuilt as they were at the decision's instant, the decision is evaluated again with the reference evaluator of `@spinajs/authz-ir`, and the answer says whether the log can be trusted for it. Support uses it to answer "why was I denied yesterday?" after the data has moved on.

Replay needs the [database decision log](08-database-audit.md#authz_decision_log), the history of authz state (the audit trail `authz-state`, which `@spinajs/authz-replay` records) and the [policy versions](09-policy-versions.md). It is reached through `spinajs authz:replay <id>` or, in an app with `@spinajs/authz-http`, `GET /authz/decisions/:id/explain` ([Explain](../authz-http/09-explain.md#the-decisions-route)).

## Setup

```ts
import '@spinajs/authz-replay';          // logged decisions, policy versions, relation columns of @AccessResource models
import '@spinajs/authz-replay/rebac';    // tuples            (only the stores the app uses)
import '@spinajs/authz-replay/rbac';     // assignments, stored rules
import '@spinajs/authz-replay/abac';     // stored policies

export default {
  db: {
    Aliases: { 'authz-audit': 'default' },
    WriteCapture: { Required: ['authz_rebac_tuple', 'authz_assignment', 'authz_rule', 'authz_policy', 'authz_scope_attribute'] },
  },
  audit: { trails: { 'authz-state': { table: 'authz_state_history', retentionDays: 400 } } },
  authz: {
    decisionLog: { mode: 'all' },
    changelog: { policyVersion: 'record' },
  },
  replay: { domains: { authz: { maxChanges: 50000, concurrency: 2 } } },
};
```

Importing `@spinajs/authz-replay` registers its `DecisionReplay` as the `DecisionReplay` of `@spinajs/authz`; each subpath records the rows of one store's tables on the `authz-state` trail, and `db.WriteCapture.Required` makes a process that writes those tables without the import fail instead of writing unseen. Register `DbDecisionLog` as the `DecisionLog` so decisions are written to `authz_decision_log`.

## How a replay works

1. The record is read from `authz_decision_log` by id, on the primary. A row it cannot read back is `unreplayable` (`record`); an unknown id answers nothing.
2. The policy is the IR stored under the record's `policyHash` in `authz_policy_version`. DB-stored rules and policies are spliced in as they were at the instant.
3. Every key the evaluation reads is rebuilt at `T = loggedAt`, backwards from its current row through the changes logged after `T`. A key whose state the history cannot prove is a gap; the evaluator treats a gap as `unknown`.
4. The verdict applies the rules below in order.

| Verdict | When | The report names |
| --- | --- | --- |
| `unreplayable` | The record lacks something (a truncated principal or resource key, a type-level or `filter` decision, a SYSTEM principal, a decision denied `companions_refused`, companions that may hold a relation of a policy that marks none `companionsHold` or meet a policy compiled before `principalTypes` read them, an actor the record does not name, facts the policy needs), the policy version is missing or `'unknown'`, or the replayed answer is `unknown` | `missing[]`: each input with a reason, such as `policy_version`, `column:<type>`, a gap key, an opaque term, a caveat parameter, `limit`, `history-budget` or `timeout` |
| `divergent` | The stored policy does not hash to its key, the replayed answer differs from the logged one, or captured inputs hash or read differently | `divergence[]`: `policy-hash`, `outcome` (with `(cached)` for a cached decision), `inputs-hash` or `captured-state` |
| `faithful` | Otherwise | `evidence`: `inputs-hash` with captured inputs, `outcome` without |

A `divergent` verdict with complete history means a write outside the changelog on a key without logged history, a difference between the IR and the engine, or a cached decision; the report cannot tell them apart. `currentPolicy` says whether the record's policy is the one its domain runs now: a record of an older deploy replays all the same.

## What it cannot prove

- **Inputs not captured.** The condition context holds only what the record holds. With `authz.decisionLog.captureInputs` off (the production default) every decision that reached a caveat over `env` or principal or resource attributes is `unreplayable`, naming the parameter. Application condition functions are `unknown` in any case: their code at `T` is gone. Captured values JSON cannot hold are stored as tags (`"<undefined>"`, `"<number:NaN>"`, `"<bigint>"`), and a request value that is literally such a string replays as what the tag stands for, so a caveat that compares it can make the replay `divergent`.
- **Records without principal facts** (logged before the facts existed, or with facts too large to store) replay `faithful` only when the outcome matches, which assumes the principal had no companions; a differing outcome is `unreplayable` (`principal-facts`).
- **Models without `toIR`.** Their votes are not in the policy version. A replay with the logged outcome is `faithful`, a differing outcome is `unreplayable` and names the model (`opaque`). Give an own model a `toIR` to have its decisions replayed.
- **Companions** are replayed where the policy reads them: through ABAC `principalTypes`, or on relations marked `companionsHold` (relations where a companion's tuples speak for the principal, as RBAC lets a companion's assignments do). RBAC role relations and the `owner`, `self` and `@Relation` columns carry the mark. Other relations are read for the principal alone, by the engine and by replay. A record with companions under a policy that marks no relation (compiled before the mark) is `unreplayable` (`principal.companions`) when a companion's type may hold a stored relation. An app with `authz.principals.companions: 'refuse'` has no such records.
- **Raw SQL.** A write outside the changelog to a key that exists now is caught only where the key has logged history. A grant deleted by raw SQL after `T`, with no changelog row, is invisible whether or not it has logged history: the key is absent now and has no change after `T`, so the replay answers as if it never existed and can be `divergent`. The protection against that holds for ORM relation columns only, not for assignments and tuples.
- **Captured attributes are checked one way.** With captured inputs, each captured scope attribute is rebuilt from the attribute history. A captured path the store did not hold at `T` proves nothing (defaults and adapters fill nodes in); a logged leaf changed by raw SQL after `T` is a gap, not a finding. Attribute changes count against `maxChanges` and `maxKeys` like any other. A report without an `attribute` read does not mean the check did not run: a captured node whose store held no leaf and logged no change yields none.
- **Stored RBAC rules.** The IR cannot express a rule, so each rule held at `T` that can match the permission stays an opaque term. An expired rule still counts until it is deleted (the replay answers `unreplayable`), and a `restrict` or `cap` rule at any scope can make an RBAC allow `unreplayable`.
- **Stored ABAC policies.** A DB policy whose state at `T` is a gap, or whose stored image no longer loads, is an opaque `abac policy <id>` on both sides of every permission. A policy whose caveat name another stored policy shares, or that the stored IR holds with another meaning, is opaque across the whole domain, so any decision that reaches the ABAC relations can be `unreplayable`. When the DB store's policies at `T` do not compile together (a policy binds a permission the stored IR does not), the whole `stored:` placeholder stays opaque. Policy stores other than `DbPolicyStore` and `ConfigPolicyStore` (`MemoryPolicyStore`, an app's own) log no changes, so their `stored:` placeholder stays opaque; config policies are part of the policy version and replay in full.
- **Coverage is what the boots recorded.** History of a kind starts at the first boot that tracked it, and retention moves that start forward. A decision before it is `unreplayable`. A store that logs no changes (a memory assignment or tuple store) is never covered, so its relations are gaps naming the kind. During a rolling deploy that turns tracking on for a type, nodes of the old version keep writing without logging after the first new node restarted coverage, so decisions made before the last old node stopped are not provably replayable for that type. An app that swaps a DB store for a memory store without `changelog: false` keeps a stale horizon.
- **Long transactions.** A change is stamped when its row is inserted, not when it commits. Changes within `clockSkewMs` after `T` and `durationMs + clockSkewMs + commitLagMs` before it are gaps. A transaction that holds an authz write open longer than `commitLagMs` and commits after `T` is not detected, and neither is a transaction that loses a write and stays open longer than that window after its `lost` marker. Raise `commitLagMs` for long authz-writing transactions.
- **Membership closure** (`authz_membership` rows written outside assignments) is not replayed.

## What a report reveals

A report carries the record's principal facts (type, id, ceiling, `onBehalfOf` chain, delegation, companions), the captured principal state, attributes and `env` when `captureInputs` is on, and through `tree` and `reads` which other subjects held the relations the decision read at `T`. That is more than `authz:explain` shows, so the HTTP route checks its own permission (`authz.http.decisionsRoute.permission`, default `authz:replay`), in the record's domain too. Every answered call writes an `explain` entry naming the decision to the access domain's selected `DecisionAudit`, and a replay of a domain the caller may not see writes a `deny` entry naming the refused `authz:replay` (dropped when `authz.audit.denials` is off). Declare `authz:replay` in `authz.permissions` of the access domain and of every domain whose records it replays (or of their common parent), and grant it like an admin permission. The 404 of such a domain hides the answer, not the replay's duration (the replay runs before its domain is known), nor a replay that fails after the record is read: that is a 500.

## `spinajs authz:replay`

The command is part of `@spinajs/authz-replay` and replays through the registered `DecisionReplay` ([Switching decision replay to the trail](../../packages/authz-replay/README.md#switching-decision-replay-to-the-trail)); `@spinajs/authz-orm` no longer has it. `--max-changes` defaults to `replay.domains.authz.maxChanges`, else `replay.maxChanges`.

```
spinajs authz:replay <decisionId> [-f text|json] [--max-changes <n>] [--fail-on divergent|unreplayable|never]
```

| Option | Meaning |
| --- | --- |
| `<decisionId>` | the record's UUIDv7, the `decisionId` of its 403 |
| `-f, --format` | `text` (default): the verdict, the outcome, the policy, `missing`, `divergence` and the tree indented; `json`: the `ReplayReport` |
| `--max-changes <n>` | history changes after the decision to scan; default `replay.domains.authz.maxChanges`, else `replay.maxChanges`, capped at 500,000 |
| `--fail-on` | exit code 1 at this verdict or a worse one (`faithful` < `divergent` < `unreplayable`); default `divergent`, `never` always exits 0 |

An unknown id prints `authz:replay: no decision <id> in the decision log` and exits 1. The command runs as SYSTEM, waits while `concurrency` replays run in the process, and never opens a transaction.

```
$ npx spinajs authz:replay 019a8e2c-6c1e-7a51-9f3e-2b1c4d5e6f70
faithful (evidence: outcome)
decision 019a8e2c-6c1e-7a51-9f3e-2b1c4d5e6f70 at 2026-11-17T10:00:00.000Z in root: user:alice doc:read doc:1
outcome recorded deny, replayed deny
policy 3f1a…c2 (current); 12 changes scanned, 3 keys
tree:
  doc:1#doc:read = deny (union)
```

## Configuration

| Key `replay.domains.authz.` (default: the same key under `replay.`) | Default | Over the limit |
| --- | --- | --- |
| `maxChanges` | 50,000 (at most 500,000) | `unreplayable`, `history-budget` |
| `maxKeys` | 5,000 | `unreplayable`, `history-budget` |
| `maxDepth`, `maxCalls` | 8, 10,000 | `unreplayable`, `limit` |
| `timeoutMs` | 15,000 | `unreplayable`, `timeout` |
| `concurrency` | 2 | `DecisionReplayBusy`: HTTP 429 with `Retry-After: 5`; the CLI waits |
| `clockSkewMs` | 1,000 | the window on both sides of `T` |
| `commitLagMs` | 5,000 | the window before `T` |

A replay scans about 0.5 KB per change, so the default scan peaks near 25 MB.

## Important behaviour

- **Never inside a transaction.** The `DecisionReplay` of `@spinajs/authz-replay` refuses to run inside a transaction open on the authz connection (`ReplayInTransaction`, an `AuthzConfigError`): the history would be read from the transaction's snapshot while the stores' rows stay fresh.
- **Primary only.** Every read goes to the primary; a lagging replica would pair a stale row with a fresh history.
- **Inside a tenant scope.** With `@spinajs/tenancy-orm` installed, `readDecisionRecord`, and every replay read of a log row, sees only the records logged in that tenant: another tenant's record, one logged across all tenants (`tenant` `'*'`) and one logged with no scope answer as an unknown id. Read those with no tenant scope or inside `runAcrossTenants(reason)`. A replay may still be refused (`NotSupported`) by a history read that answers a state.
- **Policy versions are required.** A record whose hash has no row is `unreplayable` with `{ input: 'policy_version', key: <hash> }`; `spinajs authz:compile --record` stores it.

## Related

- [Database audit](08-database-audit.md): `authz_decision_log` and its columns.
- [Policy versions](09-policy-versions.md): the hash a record cites.
- [`@spinajs/authz-http` explain](../authz-http/09-explain.md#the-decisions-route): the HTTP route.
