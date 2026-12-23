# `@spinajs/authz-replay`

Answers "why was I denied yesterday?" after the data has changed. It records the history of roles, grants, policies and owners, and evaluates a logged authorization decision again as of its own instant. The report says whether the log can be trusted for that decision.

## Install

```sh
npm install @spinajs/authz-replay
npx spinajs migrate-up
```

The migrations create the trail table `authz_state_history` on the `authz` connection. Run them before the first start with the package.

## Features

| Feature | What it does |
| --- | --- |
| [Recording authz state](01-recording-authz-state.md) | Records roles, tuples, policies, file ACLs and scope attributes |
| [Relation columns](02-relation-columns.md) | Records the parent and owner columns of `@AccessResource` models |
| [Decision replay](../authz-orm/10-decision-replay.md) | Setup, how a replay works, the three verdicts, what it cannot prove |
| [`spinajs authz:replay`](../authz-orm/10-decision-replay.md#spinajs-authzreplay) | Replays one logged decision from a terminal or CI |
| [Explain route](../authz-http/09-explain.md#the-decisions-route) | The same report over HTTP, from `@spinajs/authz-http` |

## Quick start

Replay needs three things: decisions in the database log, stored policy versions, and the history this package records.

```ts sample
import { DI } from '@spinajs/di';
import { DecisionLog, DecisionReplay } from '@spinajs/authz';
import { DbDecisionLog } from '@spinajs/authz-orm/audit';
import '@spinajs/authz-replay'; // relation columns and scope attributes
import '@spinajs/authz-replay/rbac'; // roles and rules in the database

// decisions go to the table authz_decision_log
DI.register(DbDecisionLog).as(DecisionLog);

// config/authz.ts
export default {
  db: {
    Aliases: { 'authz-audit': 'default' }, // the connection of the decision log
    WriteCapture: { Required: ['authz_assignment', 'authz_rule', 'authz_scope_attribute'] },
  },
  authz: {
    decisionLog: { mode: 'all' },
    changelog: { policyVersion: 'record' },
    orm: { requireHistory: true },
  },
};

export async function whyDenied(decisionId: string) {
  const replay = await DI.resolve(DecisionReplay);
  return replay.replay(decisionId);
}
```

The alias `authz-audit` has no default. Without it, or without `DbDecisionLog`, no decision reaches the [database log](../authz-orm/08-database-audit.md) and there is nothing to replay. The id of a decision is the `decisionId` of its 403 answer.

`replay()` checks no permission, and a report names the rights of other people: see [What a report reveals](../authz-orm/10-decision-replay.md#what-a-report-reveals).

> [!WARNING]
> Import the package, and the entry points of the stores you use, in **every** process that writes roles, grants or resource rows, workers and seeds included. A change written without them is missing from the history, and a replay then answers from a wrong state. [Make it fail instead](01-recording-authz-state.md#refuse-unrecorded-writes).

## Not in this package

- The decision log and the policy versions: [Database audit](../authz-orm/08-database-audit.md) and [Policy versions](../authz-orm/09-policy-versions.md) of `@spinajs/authz-orm`.
- Why a caller is allowed or denied **now**: [Explain](../authz-http/09-explain.md).
- Replaying a decision of your own domain, such as a price: [`@spinajs/replay-orm`](../replay-orm/README.md).

## Configuration

The package declares the trail that holds the history:

| Key | Default |
| --- | --- |
| `audit.trails.authz-state.table` | `authz_state_history` |
| `audit.trails.authz-state.connection` | `authz` |
| `audit.trails.authz-state.retentionDays` | `400` |

Change these three keys only. With `omit`, `mask`, `hash` or a shipping store on this trail, every replay is `unreplayable`. So is a decision older than `retentionDays`.

The limits of a replay are `replay.domains.authz.*`: see [Configuration](../authz-orm/10-decision-replay.md#configuration).

## Related packages

- [`@spinajs/authz-orm`](../authz-orm/README.md): the decision log, policy versions and resource models.
- [`@spinajs/replay`](../replay/README.md): the replay service, the verdict rules and the limits.
- [`@spinajs/orm-history`](../orm-history/README.md): the row history the state is rebuilt from.
