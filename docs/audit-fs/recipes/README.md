# audit-fs recipes

Task-first guides to `@spinajs/audit-fs`: recording file actions of chosen providers, and refusing them when the trail cannot record them.

| Recipe | Use it when |
| --- | --- |
| [Record who read and changed files on chosen providers](01-record-file-actions.md) | You need to answer who read, wrote or deleted a file, for some providers and not others |
| [Refuse file actions the trail cannot record](02-refuse-unrecorded-file-actions.md) | Every access to some files must be on record, even while the audit store is down |
