# @spinajs/queue-templates-pdf

For editing this package. Behaviour and API:
[docs/queue-templates-pdf/README.md](../../docs/queue-templates-pdf/README.md).

`RenderPdfJob` runs in the consumer and only supervises; the worker process it forks does the render. A mistake leaves
a job that never settles or a worker that never exits.

## Test

From `packages/queue-templates-pdf`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm -t 20000 test/<file>.test.ts -g "<name>" -b`.
Without `--no-config` the whole suite runs. `supervisor.test.ts` uses a fake child; `render.test.ts` launches Chromium
in the test process. No test forks `render-worker.ts`: after changing it, run one job through a real `RenderPdfJob`.

## Invariants

- **Nothing heavy in the consumer.** Template compile, Chromium and the upload belong in `renderPdfToProvider`.
- **Every end of a job goes through `settle`** in `superviseChild`. It clears the timer and the listeners once, so a
  late `exit` cannot fail a finished job. Progress writes are never awaited and never fail the render.
- **The worker sends one `done` or `error`, disposes DI and exits.** Without the exit Chromium and the process stay.
- **Timeout is `SIGTERM`, then `SIGKILL` after `KILL_GRACE_MS`.** The worker's `SIGTERM` handler deletes what is in
  `activeTempFiles`, so a new temp file must be added there before it is written.
- **The request crosses IPC as JSON.** No functions, dates or class instances in `IRenderRequest`.
- **`fork` passes `process.argv.slice(2)`**: the worker finds the app's configuration through `--app`, `--apppath` and
  `--env`.

## Where a change reaches further

- **A new job field** goes into `IRenderPdfJobPayload`, a field of `RenderPdfJob`, `buildRequest`, `IRenderRequest` and
  the payload table in `docs/queue-templates-pdf/01`. A field missing in `buildRequest` is dropped without an error.
- **The class name `RenderPdfJob` is stored and routed on**: message `Name`, `queue_jobs.Name` and `queue.routing`.
  Renaming it strands queued messages.
- Applications write their own workers against `WorkerMessage` and `renderPdfToProvider`. Keep both
  compatible: `superviseChild` must accept what an older worker sends.
