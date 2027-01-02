# Endpoints

Every route of `@spinajs/scheduler-http` calls one method of `SchedulerService` and answers its result unchanged, except that the [list of runs](#runs) carries its paging data in headers. The types `ScheduleInfo`, `ScheduleDetail`, `RunInfo`, `RunDetail`, `ErrorGroupInfo` and `PruneResult` are exported from `@spinajs/scheduler`.

## Schedules

| Method and path | Permission | Answer |
| --- | --- | --- |
| `GET /scheduler/schedules` | `scheduler:read` | 200 `ScheduleInfo[]` |
| `GET /scheduler/schedules/:name` | `scheduler:read` | 200 `ScheduleDetail` |
| `POST /scheduler/schedules/:name/runs` | `scheduler:run` | 202 `{ runId }`; with `wait` see [Start a run](#start-a-run) |
| `POST /scheduler/schedules/:name/retry-failed` | `scheduler:run` | 202 `{ runIds }` |
| `POST /scheduler/schedules/:name/pause` | `scheduler:manage` | 200 `ScheduleInfo` |
| `POST /scheduler/schedules/:name/resume` | `scheduler:manage` | 200 `ScheduleInfo` |
| `GET /scheduler/schedules/:name/events` | `scheduler:read` | [Event stream](02-live-updates.md) |

| Body of | Fields |
| --- | --- |
| `runs` | `params?`, `force?`, `wait?` |
| `retry-failed` | `since`: retry the runs that failed after this time |
| `pause` | `hard?`: `true` refuses manual runs and retries too |

## Runs

| Method and path | Permission | Answer |
| --- | --- | --- |
| `GET /scheduler/runs` | `scheduler:read` | 200 `RunInfo[]`, newest first, paged by [headers](../http/10-responses.md#list-replies) |
| `GET /scheduler/runs/:id` | `scheduler:read` | 200 `RunDetail` |
| `GET /scheduler/runs/:id/events` | `scheduler:read` | [Event stream](02-live-updates.md) |
| `POST /scheduler/runs/:id/cancel` | `scheduler:run` | 202 `RunInfo` |
| `POST /scheduler/runs/:id/retry` | `scheduler:run` | 202 `{ runId }` of the new run |

The list takes the query parameters `schedule`, `status`, `trigger`, `from`, `to`, `limit` (50 by default, 500 at most) and `offset`. The body is the runs of the page; `X-Total-Count` is the number of runs that match the filters, `Content-Range` says which of them the page holds, and `Link` has the addresses of the first, previous, next and last page with the same filters:

```http
GET /scheduler/runs?status=failed&limit=50&offset=50

HTTP/1.1 200 OK
X-Total-Count: 120
Content-Range: items 50-99/120
Link: </scheduler/runs?status=failed&limit=50&offset=0>; rel="first", </scheduler/runs?status=failed&limit=50&offset=0>; rel="prev", </scheduler/runs?status=failed&limit=50&offset=100>; rel="next", </scheduler/runs?status=failed&limit=50&offset=100>; rel="last"
```

The body of `retry` is `{ fromStep?, params?, resume? }`.

## Errors and maintenance

| Method and path | Permission | Answer |
| --- | --- | --- |
| `GET /scheduler/errors` | `scheduler:read` | 200 `ErrorGroupInfo[]`, filtered by `schedule` and `status` |
| `PATCH /scheduler/errors/:fingerprint` | `scheduler:manage` | 200 `ErrorGroupInfo`; the body is `{ status }`: `open`, `resolved` or `ignored` |
| `POST /scheduler/prune` | `scheduler:manage` | 200 `PruneResult` |

## Start a run

Without `wait` the answer comes at once: 202 with the `runId`. With `wait: true` the request stays open until the run ends, for at most `scheduler.http.runWaitTimeout`:

| Status | Body | Meaning |
| --- | --- | --- |
| 200 | `{ runId, run }` | The run ended: `succeeded`, `failed`, `dead`, `aborted`, `skipped` or `misfired` |
| 202 | `{ runId, run }` | The time ran out and the run goes on |

A 200 says that the run ended, not that it succeeded: read `run.status`. The run may execute on another replica. For long work, follow the [event stream](02-live-updates.md) instead of a long wait.

## Error statuses

| Status | When |
| --- | --- |
| 400 | The parameters do not match the schema of the schedule; the body lists `errors`. Or a schedule with `tenancy: 'each'` is named without a tenant |
| 401, 403 | No caller, or the permission is missing where the request runs |
| 404 | No such schedule, run or error group, or it is not visible in this tenant |
| 409 | The schedule runs already (the body holds that `runId`), is paused hard, or the run is in the wrong state |

## What a run shows

Whoever holds `scheduler:read` can read the data of the jobs:

| Where | What it holds |
| --- | --- |
| Every run, in lists too | `params`, `result`, `message`, `triggeredBy`, and `error` with its message, stack and data |
| `GET /scheduler/runs/:id` | Also the `checkpoint`, the last 200 log lines, the error of each attempt, and each step with its `result`, message and error |
| Event streams | Messages, log lines with their data, errors |
| Error groups | A sample message and stack |

With `scheduler:run` alone, `cancel` and a start with `wait` answer the fields of the first row.

The `result` of a step is its return value:

| Fields of a step | Meaning |
| --- | --- |
| `resultStored: true` | `result` is what the step returned; `null` means it returned nothing |
| `resultStored: false`, status `succeeded` | The value was not kept: not JSON, larger than `scheduler.maxStepResultBytes` (64 KiB), or opted out |
| `resultStored: false`, another status | The step has not succeeded |

`ctx.step(name, fn, { persistResult: false })` keeps this one value out of the database and out of the answer. It hides nothing else: params, the result of the run, the checkpoint, messages, logs and errors stay readable, so put no secret there. A retry that resumes runs such a step again.

## Related

- [Live updates](02-live-updates.md)
- [Run a job on demand](../scheduler/recipes/03-run-on-demand.md)
- [Inspect, cancel, retry and pause runs](../scheduler/recipes/05-operate-runs.md)
