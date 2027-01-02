# @spinajs/scheduler-http

HTTP API and live Server-Sent Events stream for [`@spinajs/scheduler`](../scheduler). Every endpoint calls one
`SchedulerService` method, the same method the `scheduler:*` CLI commands call, and returns its result unchanged; only
the runs list moves its paging data into response headers.

## Install

```bash
npm install @spinajs/scheduler @spinajs/scheduler-http
```

The package configuration adds its controllers to `system.dirs.controllers`, declares the three `scheduler:*`
permissions in `authz.permissions` and, for apps that load `@spinajs/authz-rbac`, grants all of them to `admin`
through the `admin.scheduler` sub-role.

Installing the package turns it on. `@spinajs/configuration` merges the config of every installed `@spinajs/*`
package, so the routes and permissions above are there in any app with the package in `node_modules`, whether the
app imports it or not (without a manifest; in the manifest's `prefer` and `require` modes only the packages the app
depends on load, see [config files](../../docs/configuration/03-config-files.md#with-a-manifest)). The controllers use the models of `@spinajs/scheduler`, and the Orm binds only the models
registered before it resolves. Import `@spinajs/scheduler` before `Orm` resolves:

```ts
import '@spinajs/scheduler';
// ... bootstrappers, Configuration
await DI.resolve(Orm);
```

Otherwise the scheduler service fails when a controller first resolves it, with an `OrmException` that names the
model: `ScheduleModel.<method>(): the Orm has not installed the model methods of ScheduleModel; …`.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `scheduler.http.sse.heartbeat` | `15000` | ms between `: ping` comments on open event streams; `0` disables |
| `scheduler.http.runWaitTimeout` | `30000` | ms a run-now request with `wait: true` waits for the run to end before it answers 202 with the unfinished run; at most `2147483647` (about 24.8 days), there is no unbounded setting |

## Permissions

Every route carries one `@Access` of `@spinajs/authz-http`. Where it is checked follows the tenant of the request:

| Request | Checked at | Reaches |
|---|---|---|
| without `@spinajs/tenancy/scheduler`, or with no tenant | `$global` | the schedules and runs of no tenant (without tenants: all of them) |
| inside a tenant | `tenant:<id>` | that tenant's instances of `tenancy: 'each'` schedules and their runs |
| across all tenants (`@AllTenants(reason)`) | `$global` | every instance and run |

Four routes are checked at `$global` in every case, because what they reach is not kept per tenant: `GET /scheduler/errors`, `PATCH /scheduler/errors/:fingerprint`, `GET /scheduler/schedules/:name/events` and `POST /scheduler/prune`.

So a role assigned at the global scope passes in every tenant the operator can enter, and a role assigned at `tenant:acme` passes in requests inside acme only: inside globex it gets 403, also when the operator may enter globex. A role held in another scope (an org, a team), or a token limited to one, gets 403. A global schedule is not visible inside a tenant (404). A request without an authenticated principal gets 401. A UI that asks `POST /user/access/checks` whether to show an action asks on `{ type: 'tenant', id }` inside a tenant and on `$global` elsewhere.

| Tier | Permission | Routes |
|---|---|---|
| read | `scheduler:read` | lists, details, error groups, live events |
| run | `scheduler:run` | run now, cancel, retry, retry failed |
| manage | `scheduler:manage` | pause, resume, error status, prune |

The routes check exactly one permission each, so a role that runs schedules needs `scheduler:read` too to see them.
Grant them through your authorization model, e.g. an RBAC role:

```ts
authz: {
  rbac: {
    roles: {
      'scheduler-operator': { grants: ['scheduler:read', 'scheduler:run'] },
    },
  },
}
```

and assign it at the global scope, without `-s`: `npx spinajs authz:assign user:<id> scheduler-operator`. For the operators of one tenant:

```ts
'scheduler.tenant-operator': { scopeTypes: ['tenant'], grants: ['scheduler:read', 'scheduler:run'] },
```

`npx spinajs authz:assign user:<id> scheduler.tenant-operator -s tenant:acme`. The operator must also be able to enter the tenant (with `@spinajs/tenancy-orm/authz`: `tenant.member`).

When `TenantMiddleware` runs on every route, these routes need a tenant. Give platform operators the schedules of no tenant on a path of their own:

```ts
@NoTenant()
@BasePath('platform/schedules')
export class PlatformSchedulesController extends SchedulesController {}
```

Every mutating call records the caller as `triggeredBy`: a user signed in with a session as `kind: 'user'`, a
user's api token, or an agent token acting for a user, as `kind: 'token'` with that user's id, and a service
principal as `kind: 'service'`. `name` is the user's `Login` (else `Email`). Other principals get 403.

## Endpoints

| Method | Path | Tier | Answer |
|---|---|---|---|
| GET | `/scheduler/schedules` | read | 200 `ScheduleInfo[]` |
| GET | `/scheduler/schedules/:name` | read | 200 `ScheduleDetail`, 404 |
| POST | `/scheduler/schedules/:name/runs` `{ params?, force?, wait? }` | run | 202 `{ runId }`; with `wait` 200 `{ runId, run }` when the run ended, 202 `{ runId, run }` when the wait timed out; 400 `{ errors }`; 404; 409 `{ runId }` |
| POST | `/scheduler/schedules/:name/retry-failed` `{ since }` | run | 202 `{ runIds }` |
| POST | `/scheduler/schedules/:name/pause` `{ hard? }` | manage | 200 `ScheduleInfo` |
| POST | `/scheduler/schedules/:name/resume` | manage | 200 `ScheduleInfo` |
| GET | `/scheduler/schedules/:name/events` | read | SSE |
| GET | `/scheduler/runs?schedule=&status=&trigger=&from=&to=&limit=&offset=` | read | 200 `RunInfo[]`; total in `X-Total-Count`, range in `Content-Range`, other pages in `Link` |
| GET | `/scheduler/runs/:id` | read | 200 `RunDetail`, 404 |
| GET | `/scheduler/runs/:id/events` | read | SSE |
| POST | `/scheduler/runs/:id/cancel` | run | 202 `RunInfo`, 409 if it ended |
| POST | `/scheduler/runs/:id/retry` `{ fromStep?, params?, resume? }` | run | 202 `{ runId }`, 409 if not retryable |
| GET | `/scheduler/errors?schedule=&status=` | read | 200 `ErrorGroupInfo[]` |
| PATCH | `/scheduler/errors/:fingerprint` `{ status }` | manage | 200 `ErrorGroupInfo`, 404 |
| POST | `/scheduler/prune` | manage | 200 `PruneResult` |

Statuses for service errors follow `httpStatusForError()` of `@spinajs/scheduler`. `wait: true` creates the run and
holds the request until the run ends, at most `scheduler.http.runWaitTimeout` ms. The loop that executes the run may
be on another replica: the serving process sees its end through the journal.
- A run that ended answers **200** `{ runId, run }`, with `run` in a final status (`succeeded`, `failed`, `dead`,
  `aborted`, `skipped`, `misfired`).
- When the time runs out first, the answer is **202** `{ runId, run }`: the `{ runId }` of the answer without `wait`,
  plus the run not finished yet (`queued`, `running`, `retrying` or `emitted`, `finishedAt` null). Follow it through
  `GET /scheduler/runs/:id` or its event stream.
- A client tells the two apart by the status code, or by `isTerminalStatus(run.status)` of `@spinajs/scheduler` /
  `run.finishedAt !== null`.

Follow long runs through the event stream instead of a long wait.

`GET /scheduler/runs/:id` returns each step's stored return value as `steps[].result`, under `scheduler:read`, like the
run's own `result`. `steps[].resultStored` says whether a value was kept. `true` with `result: null` means the step
returned nothing (or returned null). `false` means the step has not succeeded (see `status`); with status `succeeded`
it means the value was dropped. A `skipped` step of a resumed retry carries the earlier attempt's value and has
`resultStored: true`. A value is kept
only when it is JSON and fits `scheduler.maxStepResultBytes` (64 KiB by default). The detail lists the steps of every
attempt, so it holds at most step rows × that bound. Mark a step whose value must not be
readable with `ctx.step(name, fn, { persistResult: false })`; it is then not stored at all, and a resumed retry runs
that step again. Lists (`/scheduler/runs`, `recentRuns`) carry no steps.

## Live updates (Server-Sent Events)

```ts
const source = new EventSource(`/scheduler/runs/${runId}/events`, { withCredentials: true });
source.addEventListener('progress', (e) => render(JSON.parse(e.data)));
source.addEventListener('status', (e) => {
  const { status } = JSON.parse(e.data);
  // isTerminalStatus() of @spinajs/scheduler; `retrying` and `emitted` are not final, so keep listening
  if (['succeeded', 'failed', 'dead', 'aborted', 'skipped', 'misfired'].includes(status)) source.close();
});
```

```bash
curl -N -H 'Accept: text/event-stream, application/json;q=0.5' -H 'Last-Event-ID: 12' \
  --cookie "ssid=$SSID" http://localhost:1337/scheduler/runs/$RUN_ID/events
```

- Events: `status`, `step-start`, `step-end`, `progress`, `message`, `log`, `error`; `data` is the event as JSON.
- Run stream: `id` is the run event `seq`. Without `Last-Event-ID` the stream starts with the run's history; a
  reconnect with `Last-Event-ID` (`EventSource` sends it on its own) replays only the missed events. Replay reads
  the scheduler's event journal, so it works on any replica. The stream ends after the terminal `status` event; it
  stays open through `retrying` (automatic retries keep the same run id) and `emitted`. An emitted run can still
  end `failed` (reason `emit-timeout`) or `aborted` (reason `cancelled`) without its queue job; both are terminal
  and close the stream. Close the `EventSource` yourself on the terminal status, or it reconnects to a stream that
  ends at once.
- Schedule stream: all runs of a schedule; `id` is the global event position, which becomes visible in commit
  order on every replica. Without `Last-Event-ID` only new events are sent; with it, every event of the schedule
  after that id is replayed first, on whichever replica the reconnect lands, with nothing lost. The stream stays open.
  Inside a tenant it answers 400. The stream of a `tenancy: 'each'` schedule carries the runs of every tenant and needs
  `@AllTenants(reason)`; with no tenant it answers 400 too.
- Progress: stored `progress` events are capped per run. After the cap, a running run still sends its latest value
  per step as `progress` events with `"synthetic": true`; they repeat the last `id`, so a reconnect resumes at the
  last real event and still shows the current percentage.
- Heartbeat: a `: ping` comment every `scheduler.http.sse.heartbeat` ms keeps proxies from closing idle streams.
  Responses carry `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`, so compression and nginx
  buffering stay out of the way.
- Errors: a client that accepts only `text/event-stream` gets `406` instead of `401/403/404`, because error
  bodies are JSON or HTML. Send `Accept: text/event-stream, application/json;q=0.5` to receive the real status.
- Open streams are closed, and their connections dropped, when the HTTP server shuts down, so `stop()` does not
  wait for its watchdog.
- The CLI follows the same stream: with `scheduler.cli.http.baseUrl` set, `scheduler:run --follow` and
  `scheduler:run:show --follow` read `/scheduler/runs/:id/events` and resume with `Last-Event-ID`.
