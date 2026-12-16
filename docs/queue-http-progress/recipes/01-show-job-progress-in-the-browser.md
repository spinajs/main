# Show a job's progress in the browser

A user clicks "Export", the server starts a background job and answers at once, and the page shows a progress bar until the export is ready. `@spinajs/queue-http-progress` gives you the status route the page polls. You write the job, the route that starts it, and a few lines of browser code.

## When to use

- A request starts work that takes seconds or minutes (exports, imports, reports) and the user waits for it on the page.
- Each user may see only the jobs they started, without an ownership check of your own.
- You want retries, failures and the final result to reach the page, not only a percentage.

## What you need

- Packages: `@spinajs/queue-http-progress`, `@spinajs/queue`, `@spinajs/http`, `@spinajs/authz-queue`, `@spinajs/authz-orm`
- A working queue with job tracking: a transport connection and the `queue_jobs` table. Set it up with [Run a background job and track its progress](../../queue/recipes/01-run-a-background-job.md); this recipe starts where that one ends.
- Signed-in users: an authentication that leaves `req.storage.Principal` on the request ([Request authentication](../../authn-http/01-request-authentication.md), [Principal resolution](../../authz-http/03-principal-resolution.md)).

## Steps

1. Import `@spinajs/authz-queue` and `@spinajs/authz-queue/jobs` once at startup. The root import stamps the signed-in user on every emitted message as its initiator. The `/jobs` subpath makes `queue_jobs` rows the `job` resource and grants the `user` role `job:read` on the jobs it started.
2. Write the job. Report `phase` and `message` at the steps a user cares about: those writes are never throttled.
3. Emit the job inside the request and answer `202 Accepted` with the job id and the status URL. Installing `@spinajs/queue-http-progress` already mounted `GET /jobs/v1/:jobId/status`.

```ts sample
import '@spinajs/authz-queue';
import '@spinajs/authz-queue/jobs';
import { BaseController, BasePath, HTTP_STATUS_CODE, Ok, Post } from '@spinajs/http';
import { Job, JobProgressCallback, QueueJob } from '@spinajs/queue';

@Job({ runAs: 'initiator' })
export class CatalogExportJob extends QueueJob {
  public Format: 'csv' | 'xlsx';

  public async execute(progress: JobProgressCallback) {
    const pages = 20;
    await progress(0, { phase: 'reading', message: 'Reading the catalog' });

    for (let page = 1; page <= pages; page++) {
      // ... read one page of products and append it to the file ...
      await progress(Math.floor((page / pages) * 90));
    }

    await progress(95, { phase: 'storing', message: 'Saving the file' });
    return { file: `exports/catalog.${this.Format}` };
  }
}

@BasePath('catalog')
export class CatalogExportController extends BaseController {
  @Post('export')
  public async export() {
    const jobId = await CatalogExportJob.emit({ Format: 'csv' });
    const statusUrl = `/jobs/v1/${jobId}/status`;

    return new Ok({ jobId, statusUrl }, { StatusCode: HTTP_STATUS_CODE.ACCEPTED, Headers: [{ Name: 'Location', Value: statusUrl }] });
  }
}
```

4. In the browser, post the export, then poll the status URL once a second. Retry a `404` for a while: the row appears only when a worker picks the job up. Stop at `success`, `error` or `dead`.

```ts sample
import type { IJobStatusResponse } from '@spinajs/queue-http-progress';

// Dates arrive as ISO strings in JSON.
type JobStatusJson = Omit<IJobStatusResponse, 'createdAt' | 'finishedAt'> & { createdAt?: string; finishedAt?: string };

const FINAL = new Set(['success', 'error', 'dead']);
const PICKUP_TIMEOUT_MS = 30_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function followJob(statusUrl: string, onUpdate: (status: JobStatusJson) => void, signal: AbortSignal): Promise<JobStatusJson> {
  const pickupDeadline = Date.now() + PICKUP_TIMEOUT_MS;

  for (;;) {
    const res = await fetch(statusUrl, { credentials: 'include', signal });

    if (res.status === 200) {
      const status = (await res.json()) as JobStatusJson;
      onUpdate(status);
      if (FINAL.has(status.status)) return status;
    } else if (res.status !== 404 || Date.now() > pickupDeadline) {
      throw new Error(`${statusUrl}: HTTP ${res.status}`);
    }

    await sleep(1000);
    signal.throwIfAborted();
  }
}

function describe(status: JobStatusJson): string {
  if (status.status === 'retrying') {
    return `Retrying, attempt ${(status.attempt ?? 0) + 1} of ${status.maxAttempts}: ${status.error ?? ''}`;
  }
  return status.message ?? status.phase ?? status.status;
}

export async function exportCatalog(bar: HTMLProgressElement, label: HTMLElement, signal: AbortSignal): Promise<string | undefined> {
  const started = await fetch('/catalog/export', { method: 'POST', credentials: 'include', signal });
  const { statusUrl } = (await started.json()) as { jobId: string; statusUrl: string };

  const done = await followJob(
    statusUrl,
    (status) => {
      bar.value = status.progress;
      label.textContent = describe(status);
    },
    signal,
  );

  if (done.status !== 'success') {
    label.textContent = `Export failed: ${done.error ?? 'unknown error'}`;
    return undefined;
  }
  return (done.result as { file: string }).file;
}
```

Pass the `signal` of an `AbortController` you abort when the user leaves the page, so the polling stops with it.

## How it works

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as Web process
  participant Q as Worker
  participant DB as queue_jobs
  B->>W: POST /catalog/export
  W->>W: emit, Initiator = signed-in user
  W-->>B: 202 jobId, statusUrl
  B->>W: GET /jobs/v1/:jobId/status
  W-->>B: 404, no row yet
  Q->>DB: insert row with InitiatorType and InitiatorId
  Q->>DB: progress, phase, message
  B->>W: GET /jobs/v1/:jobId/status
  W->>DB: load row as SYSTEM
  W->>W: job:read on the row, owner = caller
  W-->>B: 200 status, progress, phase, message
```

- `emit()` runs inside the request, so the `AuthzQueueHook` of `@spinajs/authz-queue` writes the caller into `message.Initiator`. The worker stores it in `InitiatorType` and `InitiatorId`; that pair is the job's `owner`.
- `@Job({ runAs: 'initiator' })` runs `execute()` as that user, so authorization checks inside the job see the user's rights. Without it the job runs unattended and every check it makes is denied.
- The status route loads the row as `SYSTEM`, then checks `job:read` on it. The `user` role's grant holds only when the row's owner is the caller. An unknown job and another user's job both answer `404`.
- Progress without `phase` or `message` is saved only after it rose 5 percent or a second passed since the last write (`queue.progress.minDelta`, `queue.progress.minInterval`). Polling faster than once a second shows the same value twice.

The full route flow, the response fields and the status codes are in [Job status route](../01-job-status-route.md).

## Variations

- **Return a download link instead of the raw result.** `getStatus()` returns an `Ok` whose `data` you can replace. Subclass `JobsController`, redeclare the route, call `super.getStatus()` and reshape the body; the lookup and the owner check stay as they are.

```ts sample
import { DI } from '@spinajs/di';
import { Access } from '@spinajs/authz-http';
import { Get, Ok, Param, Req } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { IJobStatusResponse, JobsController } from '@spinajs/queue-http-progress';

export class DownloadLinkJobsController extends JobsController {
  @Get(':jobId/status')
  @Access('job:read')
  public async getStatus(@Param() jobId: string, @Req() req: Request): Promise<Ok> {
    const res = await super.getStatus(jobId, req);
    const { result, ...status } = res.data as IJobStatusResponse;
    const file = status.status === 'success' ? (result as { file?: string } | undefined)?.file : undefined;

    res.data = { ...status, downloadUrl: file ? `/downloads/${encodeURIComponent(file)}` : undefined };
    return res;
  }
}

DI.register(DownloadLinkJobsController).as(JobsController);
```

- **Hide old jobs, move the route or change its authz domain.** Override `canRead()`, put `@BasePath` on the subclass or redeclare `getStatus` with `@Access('job:read', { domain })`: see [Customising the status route](../02-customising-the-status-route.md).
- **Skip the polling.** Push each change to the page over one connection: [Stream a job's progress with server-sent events](02-stream-job-progress-with-server-sent-events.md).
- **Show progress in a server-side view.** Read the row yourself with `JobModel.query().byJobId(jobId).first()`, as in [the queue recipe](../../queue/recipes/01-run-a-background-job.md#steps); you then do the ownership check yourself ([Job rows as a resource](../../authz-queue/03-job-resource.md#examples)).

## Pitfalls

- **One `404` does not mean the job is lost.** Between `emit()` and the worker's pickup the row does not exist. Retry a `404` for as long as a pickup can take on your broker.
- **A job emitted outside a request has no owner.** A cron callback or a script has no signed-in user, so the initiator stays empty and the user cannot poll the job. See [Let support staff read every job](03-let-support-staff-read-every-job.md#jobs-nobody-owns).
- **The status URL ignores the route prefix.** With `http.controllers.route.prefix` set (for example `api`), the route is `/api/jobs/v1/:jobId/status`; build `statusUrl` with the prefix.
- **Importing only `@spinajs/authz-queue` is not enough.** Without the `/jobs` subpath nobody holds `job:read`, and the boot fails or the route answers 403 to everyone ([Job rows as a resource](../../authz-queue/03-job-resource.md#important-behaviour)).
- **`result` goes to everyone who may read the job.** Return a file path or an id, never a secret; support staff with an unconditional grant see it too.
- **One `JobsController` subclass per app.** The variations above and the stream of recipe 02 each subclass it; put them into one class registered with `DI.register(...).as(JobsController)`.

## See also

- [Job status route](../01-job-status-route.md)
- [Customising the status route](../02-customising-the-status-route.md)
- [Run a background job and track its progress](../../queue/recipes/01-run-a-background-job.md)
- [Retry failed jobs and dead-letter the rest](../../queue/recipes/03-retry-and-dead-letter.md)
- [Job authorization](../../authz-queue/01-job-authorization.md)
