# Let support staff read every job

By default a user reads only the jobs they started. Support staff need to open any job a customer asks about, and jobs started by a cron task belong to nobody. Give a `support` role an unconditional `job:read`: the status route then answers them for every job, with no code change, and a list route shows them all failed jobs.

## When to use

- A customer reports "my export failed" and support must see that job's status, error and attempts.
- Jobs are emitted by cron tasks or scripts, with no signed-in user, and someone must still be able to read them.
- An operations screen lists failed jobs: all of them for support, only their own for a user.

## What you need

- Packages: `@spinajs/queue-http-progress`, `@spinajs/authz-queue`, `@spinajs/authz-orm`, `@spinajs/authz-rbac`, `@spinajs/authz-http`, `@spinajs/queue`
- The setup of [Show a job's progress in the browser](01-show-job-progress-in-the-browser.md), with `@spinajs/authz-queue/jobs` imported.
- RBAC as the authz model (`authz.models: ['RbacModel']`) and its assignment store migrated: see [Protect an operation with a permission](../../authz/recipes/01-protect-an-operation.md).

## Steps

1. Define a `support` role that grants `job:read` with no `relation`. A grant without a relation holds for every row, whoever started the job. Declare `job:read` with `list: true` only for the list route of step 3.

```ts
// config/authz.ts
export default {
  authz: {
    permissions: {
      'job:read': { list: true },
    },
    rbac: {
      roles: {
        support: { scopeTypes: ['$global'], description: 'Reads every queue job', grants: ['job:read'] },
      },
    },
  },
};
```

2. Assign the role. Use the CLI for the first support users, `AuthzAdmin` from an admin screen ([Grant and revoke access at runtime](../../authz/recipes/08-change-access-at-runtime.md)). The scope defaults to `$global`.

```sh
npx spinajs authz:assign user:42 support
```

From now on `GET /jobs/v1/:jobId/status` answers `200` to user 42 for every job.

3. Add a list of failed jobs. `.accessible('job:read')` filters the query in SQL by the caller's grants: support gets every failed job, a user only the ones they started.

```ts sample
import '@spinajs/authz-orm';
import '@spinajs/authz-queue/jobs';
import { Access } from '@spinajs/authz-http';
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { JobModel } from '@spinajs/queue';

@BasePath('jobs/v1')
export class FailedJobsController extends BaseController {
  @Get('failed')
  @Access('job:read')
  public async failed() {
    const jobs = await JobModel.query().withStatus(['error', 'dead']).accessible('job:read');

    return new Ok(
      jobs.map((job) => ({
        jobId: job.JobId,
        name: job.Name,
        status: job.Status,
        error: job.LastError,
        attempts: `${job.Attempt}/${job.MaxAttempts}`,
        startedBy: job.InitiatorId ? `${job.InitiatorType}:${job.InitiatorId}` : 'nobody',
        statusUrl: `/jobs/v1/${job.JobId}/status`,
      })),
    );
  }
}
```

## How it works

- The status route checks `job:read` on the loaded row ([Job status route](../01-job-status-route.md#how-it-works)). RBAC looks at every role the caller holds: the `user` role's grant needs the `owner` relation, the `support` role's grant needs nothing, so one allowing grant is enough.
- `@Access('job:read')` checks the permission on the type `job` before the action runs. Both roles pass it; a caller with neither gets `403`.
- `.accessible('job:read')` turns the caller's grants into a `WHERE` clause. For a user it is "`InitiatorType` and `InitiatorId` are mine"; the support grant has no condition on the initiator ([Access lists](../../authz-orm/01-access-lists.md#how-it-works)).
- Arrays from several config sources are concatenated, so the `user` role keeps the owner grant that `@spinajs/authz-queue/jobs` contributes ([Job rows as a resource](../../authz-queue/03-job-resource.md#configuration)).

## Jobs nobody owns

A job emitted with no principal in the async context (a cron callback, a script, a consumer of another job) has no `InitiatorType` and `InitiatorId`. Only a role with an unconditional `job:read`, such as `support`, can read it.

When the job is done on a user's behalf, emit it as that user instead. `authz().runAs()` sets the principal for everything the callback awaits, so `@spinajs/authz-queue` stamps the user as the initiator and they can poll the job like one they started.

```ts sample
import '@spinajs/authz-queue';
import { authz } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { Job, JobProgressCallback, QueueJob } from '@spinajs/queue';

@Job({ runAs: 'initiator' })
export class MonthlyStatementJob extends QueueJob {
  public Month: string;

  public async execute(progress: JobProgressCallback) {
    await progress(50, { phase: 'rendering', message: `Statement for ${this.Month}` });
    // ... render the statement ...
    return { file: `statements/${this.Month}.pdf` };
  }
}

export async function emitStatementFor(userId: string, month: string): Promise<string | undefined> {
  const owner: Principal = { type: 'user', id: userId, authenticated: true, source: 'scheduler', attributes: {} };
  return authz().runAs(owner, `cron:monthly-statement user=${userId}`, () => MonthlyStatementJob.emit({ Month: month }));
}
```

The `runAs` call is audited with its reason when `authz.audit.runAs` is on (the default). See [Run code without a signed-in user](../../authz/recipes/03-run-code-without-a-user.md).

## Variations

- **Time-boxed support access.** `npx spinajs authz:assign user:42 support -e 2027-01-31` gives the role until that date ([CLI commands](../../authz-rbac/13-cli-commands.md#commands)).
- **A narrower rule in code.** Override `canRead()` of `JobsController`, for example to hide jobs older than 30 days from everyone ([Customising the status route](../02-customising-the-status-route.md#canread-hide-old-jobs)).
- **Check why a read is denied.** `npx spinajs authz:explain user:42 job:read job:17` prints the deciding roles; the resource id is the row's integer `Id`, not its `JobId`.

## Pitfalls

- **Support sees results too.** The status route returns `result` to everyone who may read the job. Keep secrets out of job results, or drop `result` in a subclass ([Customising the status route](../02-customising-the-status-route.md#getstatus-return-a-smaller-response)).
- **An impersonating principal stamps no initiator.** `@spinajs/authz-queue` skips the stamp for a principal with `onBehalfOf`, a delegation or an impersonator, so the job has no owner. Use a plain user principal in `runAs`.
- **A principal type is part of the owner.** A job emitted as `service:42` is not owned by `user:42`. Build the `runAs` principal with the type your users sign in with.
- **`list: true` is needed only for `.accessible()`.** Without the list route, leave `job:read` out of `authz.permissions`; `@spinajs/authz-queue/jobs` registers it ([Job rows as a resource](../../authz-queue/03-job-resource.md#configuration)).
- **Mind the route order.** `FailedJobsController` and the status route share `jobs/v1`. `failed` is a single segment and `:jobId/status` has two, so they do not collide; a route like `:jobId` would.

## See also

- [Show a job's progress in the browser](01-show-job-progress-in-the-browser.md)
- [Job rows as a resource](../../authz-queue/03-job-resource.md)
- [Roles and permissions](../../authz-rbac/03-roles-and-permissions.md)
- [Decide on the row and filter its fields](../../authz/recipes/02-decide-on-the-row.md)
- [Retry failed jobs and dead-letter the rest](../../queue/recipes/03-retry-and-dead-letter.md)
