# replay recipes

Task-first guides to `@spinajs/replay`: making a decision replayable, replaying recordings and acting on the verdicts, replaying against versioned artifacts, and testing a replayer in memory.

| Recipe | Use it when |
| --- | --- |
| [Make a decision replayable from the ORM history](01-make-a-decision-replayable.md) | A decision must later be checked against the data it saw, and the data is in ORM models |
| [Replay a batch of recordings and sort them by verdict](02-replay-a-batch-by-verdict.md) | A job, an incident review or a CI step must replay many decisions, or one from a terminal |
| [Replay against the rule version a computation ran on](03-replay-against-the-artifact-version.md) | The computation ran on a versioned price list, rule set or policy, and you must prove which version |
| [Test a replayer without a database](04-test-a-replayer-without-a-database.md) | Each verdict of your replayer needs a test, with a history timeline written in memory |
