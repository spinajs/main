---
"@spinajs/scheduler-http": major
---

Breaking: `GET /scheduler/runs` answers a plain array of runs, no longer `{ items, total, limit, offset }`. The total is in the `X-Total-Count` header, the range of the page in `Content-Range`, and the first, previous, next and last page in `Link`.

Migration, with `fetch`:

- before: `const { items, total } = await res.json()`
- after: `const items = await res.json()` and `const total = Number(res.headers.get('X-Total-Count'))`

A page on another origin reads these headers only when CORS exposes them (`http.cors.exposedHeaders`). `SchedulerService.listRuns()` and the `scheduler:runs` command are unchanged.
