# Show users only their own jobs

Once a user can start jobs, they want to see them: "my exports", "is my import done?". Every job row in `queue_jobs` records who emitted it. Importing `@spinajs/authz-queue/jobs` turns those rows into the authz resource `job`, owned by that principal, and gives the `user` role `job:read` on its own jobs. Lists and single lookups then filter by owner with the usual authz calls.

## When to use

- A page lists the jobs the signed-in user started, with status and progress.
- A route returns the progress or result of one job, and must not leak other users' jobs.
- Support staff need to read every job, users only their own.

## What you need

- Packages: `@spinajs/authz-queue`, `@spinajs/authz-orm`, `@spinajs/authz-rbac`, `@spinajs/queue` with job tracking ([Job tracking](../../queue/03-job-tracking.md)).
- `import '@spinajs/authz-queue/jobs'` in the app entry, before the `Configuration` resolves.
- Jobs emitted where a principal is current, so their rows have an owner ([Run a job with the rights of the user who queued it](01-run-a-job-as-the-user-who-queued-it.md)).
- `queue_jobs` on the authz connection: `JobModel` uses the connection `queue`, which must be the one `db.Aliases.authz` names ([Job rows as a resource](../03-job-resource.md#important-behaviour)).

## Steps

1. Import the subpath. It registers `JobModel` as the `job` resource (owner: `InitiatorType` and `InitiatorId`), adds the `user` role's grant `{ permission: 'job:read', relation: 'owner' }`, and runs the queue's own row queries as `SYSTEM`.
2. Declare `job:read` with `list: true`, so `.accessible('job:read')` may filter lists. Give an operator role an unconditional `job:read` to read every job.

```ts
// config/authz.ts
export default {
  authz: {
    permissions: { 'job:read': { list: true } },
    rbac: {
      roles: {
        support: { grants: [{ permission: 'job:read' }] },
      },
    },
  },
};
```

3. List the current user's jobs with `.accessible('job:read')`. The query gets the owner filter; a support user's query gets none.
4. For one job, load the row by `JobId` as `SYSTEM`, then check `job:read` on it. Answer "not found" both for a missing job and for one the caller may not read, so job ids cannot be probed.

```ts sample
import '@spinajs/authz-orm';
import '@spinajs/authz-queue/jobs';
import { SYSTEM, authz } from '@spinajs/authz';
import { JOB_ACTIVE_STATUSES, JobModel } from '@spinajs/queue';

export async function myActiveJobs() {
  return await JobModel.query().whereIn('Status', JOB_ACTIVE_STATUSES).accessible('job:read');
}

export interface JobView {
  status: string;
  progress: number;
  phase?: string;
  result?: unknown;
}

export async function jobStatus(jobId: string): Promise<JobView | undefined> {
  // JobId is not the primary key, so a plain load is a multi-row select that authz-orm's guard flags.
  const row = await authz().runAs(SYSTEM, 'jobs:status-lookup', () => JobModel.where({ JobId: jobId }).first());
  if (!row) return undefined;

  const readable = await authz().can(authz().current(), 'job:read', { type: 'job', id: String(row.Id) }, row);
  if (!readable) return undefined;

  return { status: row.Status, progress: row.Progress, phase: row.Phase ?? undefined, result: row.Status === 'success' ? row.Result : undefined };
}
```

## How it works

- When a worker first receives a job, it inserts the `queue_jobs` row with `InitiatorType` and `InitiatorId` from `message.Initiator`. A job emitted with no principal has both null and no owner.
- `registerAccessResource(JobModel, 'job', { owner: { column: 'InitiatorId', typeColumn: 'InitiatorType' } })` makes `owner` compare both columns, so a principal owns a job only when its type and its id match.
- `.accessible('job:read')` asks the domain for a plan and adds it to the query: for a `user`, the owner filter; for `support`, no filter.
- `can(principal, 'job:read', ref, row)` evaluates the `owner` relation against the loaded row.
- The tracking hook wraps the consumer's and the retention purge's own row queries in `runAs(SYSTEM, 'queue:tracking', ...)`, so jobs that run as a user, or as `UNATTENDED`, still update their rows.

Details: [Job rows as a resource](../03-job-resource.md) and [Access lists](../../authz-orm/01-access-lists.md).

## Variations

- **A ready-made status route.** `@spinajs/queue-http-progress` serves `GET jobs/v1/:jobId/status` with this same check and a 404 for jobs the caller may not read ([Job status route](../../queue-http-progress/01-job-status-route.md)).
- **Other principal types.** The grant covers the `user` role only. Give a service account's role its own `{ permission: 'job:read', relation: 'owner' }` grant to let API clients poll their jobs.
- **Progress for the user.** Report it from the job with the `progress` callback of `execute()`; see [Run a background job and track its progress](../../queue/recipes/01-run-a-background-job.md).

## Pitfalls

- **Importing only the package root adds no `job` resource and no grant.** Nothing registers `job:read` and no role holds it. Granting `job:read` with `relation: 'owner'` in your own config does not help: nothing serves `owner` on `job` without the subpath.
- **Import the subpath before the `Configuration` resolves.** The grant is a configuration source; a later import is not seen until the next resolve.
- **Owner means type and id.** A `service` principal with id `alice` does not own the job the `user` `alice` emitted.
- **Any other multi-row select on `JobModel` is guarded.** Without `.accessible(...)`, `.unscoped(reason)` or `runAs(SYSTEM, ...)`, authz-orm throws `AuthzConfigError` in the `test` env and warns in development.
- **The resource id is `Id`, not `JobId`.** Check `{ type: 'job', id: String(row.Id) }`.

## See also

- [Job rows as a resource](../03-job-resource.md)
- [Job tracking](../../queue/03-job-tracking.md)
- [Decide on the row and filter its fields](../../authz/recipes/02-decide-on-the-row.md)
- [Run a background job and track its progress](../../queue/recipes/01-run-a-background-job.md)
