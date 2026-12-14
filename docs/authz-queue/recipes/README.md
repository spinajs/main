# authz-queue recipes

Task-first guides to `@spinajs/authz-queue`: jobs that run with the rights of the user who queued them, job lists that show each user only their own jobs, and permission changes that reach every node.

| Recipe | Use it when |
| --- | --- |
| [Run a job with the rights of the user who queued it](01-run-a-job-as-the-user-who-queued-it.md) | A request queues work that must respect what that user may do, or must be refused before it runs |
| [Show users only their own jobs](02-show-users-only-their-own-jobs.md) | A page or route lists jobs or reports progress, and users must not see other users' jobs |
| [Drop stale permission decisions on every node](03-drop-stale-decisions-on-every-node.md) | The app runs on several nodes, and a revoked role must stop working on all of them |

For jobs without a user (cron, scripts, `SYSTEM` maintenance) see [Run code without a signed-in user](../../authz/recipes/03-run-code-without-a-user.md); for other context carried into handlers see [Carry request context into job and event handlers](../../queue/recipes/07-carry-context-into-handlers.md).
