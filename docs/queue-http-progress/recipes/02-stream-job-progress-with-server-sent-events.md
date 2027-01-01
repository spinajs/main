# Stream a job's progress with server-sent events

`@spinajs/queue-http-progress` answers one status per request; it does not stream. When a page should not poll, add a server-sent events route next to the status route: it reuses the same lookup and owner check, and pushes each change to the browser's `EventSource` over one connection.

## When to use

- Many pages follow jobs at once, and one request per second per page is more traffic than you want.
- The browser code should be an `EventSource` with event listeners, without a polling loop and its retry logic.
- A dropped connection should resume by itself: the browser reconnects and the stream starts again from the job's current state.

## What you need

- Packages: `@spinajs/queue-http-progress`, `@spinajs/http`, `@spinajs/queue`, `@spinajs/authz-http`, `@spinajs/exceptions`, `@spinajs/di`
- The setup of [Show a job's progress in the browser](01-show-job-progress-in-the-browser.md): job tracking, `@spinajs/authz-queue/jobs`, and jobs emitted inside the user's request.
- Cookie-based sign-in. `EventSource` sends the page's cookies, but it cannot send an `Authorization` header ([Request authentication](../../authn-http/01-request-authentication.md)).

## Steps

1. Subclass `JobsController` and add a `GET :jobId/events` route with the same `@Access('job:read')` as the status route. The policy answers `401` or `403` before any stream opens.
2. Return an `SseResponse` of `@spinajs/http`. Its handler gets the open `SseStream`.
3. In the handler, call `this.getStatus()` once a second. It loads the row as `SYSTEM`, checks `job:read` on it and builds `IJobStatusResponse`, or throws `ResourceNotFound`. Send a `status` event only when the body changed.
4. Close the stream at `success`, `error` or `dead`. Give up with a `not-found` event when no readable job shows up in time.
5. Register the subclass as the override of `JobsController`, so the status route keeps working and only one controller mounts.

```ts sample
import { DI } from '@spinajs/di';
import { Access } from '@spinajs/authz-http';
import { ResourceNotFound } from '@spinajs/exceptions';
import { Get, Param, Req, SseResponse } from '@spinajs/http';
import type { Request, SseStream } from '@spinajs/http';
import { JOB_TERMINAL_STATUSES } from '@spinajs/queue';
import { IJobStatusResponse, JobsController } from '@spinajs/queue-http-progress';

const POLL_MS = 1000;
const PICKUP_TIMEOUT_MS = 30_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class LiveJobsController extends JobsController {
  @Get(':jobId/events')
  @Access('job:read')
  public events(@Param() jobId: string, @Req() req: Request) {
    return new SseResponse((stream) => this.follow(stream, jobId, req));
  }

  protected async follow(stream: SseStream, jobId: string, req: Request): Promise<void> {
    const giveUpAt = Date.now() + PICKUP_TIMEOUT_MS;
    let lastSent = '';

    while (!stream.Closed) {
      let status: IJobStatusResponse | undefined;
      try {
        status = (await this.getStatus(jobId, req)).data as IJobStatusResponse;
      } catch (err) {
        if (!(err instanceof ResourceNotFound)) throw err;
      }

      if (status) {
        const body = JSON.stringify(status);
        if (body !== lastSent) {
          stream.send({ event: 'status', data: body });
          lastSent = body;
        }
        if (JOB_TERMINAL_STATUSES.includes(status.status)) {
          stream.close();
          return;
        }
      } else if (Date.now() > giveUpAt) {
        // Same answer for an unknown job and another user's job, as the status route gives.
        stream.send({ event: 'not-found', data: { jobId } });
        stream.close();
        return;
      }

      await sleep(POLL_MS);
    }
  }
}

DI.register(LiveJobsController).as(JobsController);
```

6. In the browser, open an `EventSource` on the route and update the page from its events. Close it yourself on the last status: a stream the server ends is, for the browser, a dropped connection it reconnects to.

```ts sample
import type { IJobStatusResponse } from '@spinajs/queue-http-progress';

type JobStatusJson = Omit<IJobStatusResponse, 'createdAt' | 'finishedAt'> & { createdAt?: string; finishedAt?: string | null };

const FINAL = new Set(['success', 'error', 'dead']);

export function watchJob(jobId: string, bar: HTMLProgressElement, label: HTMLElement): () => void {
  const source = new EventSource(`/jobs/v1/${encodeURIComponent(jobId)}/events`);

  source.addEventListener('status', (event) => {
    const status = JSON.parse((event as MessageEvent<string>).data) as JobStatusJson;
    bar.value = status.progress;
    label.textContent = status.message ?? status.phase ?? status.status;

    if (FINAL.has(status.status)) {
      source.close();
      if (status.status !== 'success') label.textContent = `Failed: ${status.error ?? 'unknown error'}`;
    }
  });

  source.addEventListener('not-found', () => {
    label.textContent = 'Job not found';
    source.close();
  });

  // Sent by SseResponse when the handler throws.
  source.addEventListener('stream-error', () => {
    label.textContent = 'Progress is not available';
    source.close();
  });

  return () => source.close();
}
```

Call the returned function when the user leaves the page.

## How it works

```mermaid
sequenceDiagram
  participant B as EventSource
  participant P as AccessPolicy
  participant L as LiveJobsController
  participant DB as queue_jobs
  B->>P: GET /jobs/v1/:jobId/events
  P->>L: job:read on some job passed
  L-->>B: 200 text/event-stream
  loop every second until a final status
    L->>DB: getStatus() loads the row as SYSTEM
    L->>L: job:read on the row
    L-->>B: event status, when the body changed
  end
  L-->>B: stream closed
```

- `DI.register(LiveJobsController).as(JobsController)` makes `Controllers` mount the subclass in place of the package's controller. It inherits `GET :jobId/status` and adds `GET :jobId/events`, both under `jobs/v1` ([Customising the status route](../02-customising-the-status-route.md#how-it-works)).
- `getStatus()` uses `authzOf(req)` and `canRead(req, row)`, so the stream answers exactly what the status route would: overrides of those hooks apply to both routes.
- `SseResponse` sends the `text/event-stream` headers at once and a `: ping` comment every 15 seconds, so proxies keep the idle connection open. When the browser goes away, `stream.Closed` turns `true` and the loop ends at its next turn. When the HTTP server stops, it closes every open stream.
- If the handler throws after the stream opened, `SseResponse` logs the error, sends a `stream-error` event and closes the stream; no HTTP status can be sent any more. The event carries the error message; in production an unexpected error reads `Internal server error`.
- After a dropped connection the browser reconnects to the same URL. The new stream sends the current status first, so the page never misses the end of a job.

The stream still reads the row once a second per open page. It saves requests and client code, not database reads.

## Variations

- **Another heartbeat.** `new SseResponse(handler, { HeartbeatMs: 30_000 })` sets the ping interval; `0` turns it off.
- **Cross-origin pages.** Open the stream with `new EventSource(url, { withCredentials: true })`, and allow credentials for that origin in your CORS setup ([CORS](../../http/16-cors.md)).
- **Fewer reads for slow jobs.** Raise `POLL_MS` for jobs that run for hours. The status a page sees still lags by at most `queue.progress.minDelta` percent or `queue.progress.minInterval` ms behind the job ([Job status route](../01-job-status-route.md#important-behaviour)).
- **Other rules for who may watch.** Override `canRead()` in the same subclass; the status route and the stream both follow it ([Customising the status route](../02-customising-the-status-route.md#canread-hide-old-jobs)).

## Pitfalls

- **Every open stream holds a connection.** With a concurrency limit, each stream keeps a slot until it ends; size the limit for them ([Concurrency limit](../../http/28-concurrency-limit.md#important-behaviour)).
- **Closing only on the server makes the browser come back.** `EventSource` reconnects to a stream the server ended. Close it in the page on the final status, as the sample does.
- **A `401` or `404` before the stream opens ends `EventSource` for good.** It reconnects only after a stream that answered `200`. Show a message when its `error` event fires with `readyState` `EventSource.CLOSED`.
- **Register one `JobsController` subclass.** If you also customise the status route, put those changes into `LiveJobsController` ([Customising the status route](../02-customising-the-status-route.md#important-behaviour)).
- **A buffering proxy holds events back.** `SseResponse` sets `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`; keep a proxy in front of the app from dropping them.

## See also

- [Show a job's progress in the browser](01-show-job-progress-in-the-browser.md)
- [Job status route](../01-job-status-route.md)
- [Customising the status route](../02-customising-the-status-route.md)
- [Run a background job and track its progress](../../queue/recipes/01-run-a-background-job.md)
- [Stay responsive under load, in maintenance and on shutdown](../../http/recipes/08-stay-responsive-under-load.md)
