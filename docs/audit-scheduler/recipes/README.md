# audit-scheduler recipes

Task-first guides to `@spinajs/audit-scheduler`: an audit record of what operators do to the scheduler and of how its runs end.

| Recipe | Use it when |
| --- | --- |
| [Record who ran, paused or cancelled a job](01-record-operator-actions.md) | You must answer who changed a schedule or started a run, and refused actions must leave a record |
| [Keep an audit history of how scheduled runs ended](02-record-run-outcomes.md) | Run outcomes must be kept longer than the scheduler keeps its runs, in one timeline per schedule |
