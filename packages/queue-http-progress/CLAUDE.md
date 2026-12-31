# @spinajs/queue-http-progress

For editing this package. Behaviour and API:
[docs/queue-http-progress/README.md](../../docs/queue-http-progress/README.md). One route answers for every job, so a
mistake here shows a user the result of another user's job.

## Test

From `packages/queue-http-progress`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`,
plus `--timeout 60000`. `statusHarness()` in `test/support`
boots an HTTP server on in-memory SQLite and reads the compiled `lib/config` of every package: rebuild after a config
change. `JobsController.test.ts` stubs the authorization, so prove an access change in `status-route.test.ts`.

## Invariants

- **An unknown job and a denied job give the same 404** ("answers another user and an unknown job identically"). A
  403, or a different message, tells a caller which job ids exist.
- **The row is loaded as `SYSTEM`, then `canRead()` decides with the row as the subject.** Return or log
  nothing of the row between the two.
- **`error` leaves only for `dead`, `error` and `retrying`.** `LastError` stays after a later success; no test sets it.

## Where a change reaches further

- **The access rule**: the `job:read` grant in `authz-queue/jobs` and `B30-queue.spec.ts` in `authz-testing`.
- **`getStatus`, `authzOf` and `canRead`** are overridden by applications: docs page 02 and the recipes.
- **A new response field**: `IJobStatusResponse` and the table in `docs/queue-http-progress/01-job-status-route.md`.

## Old patterns

They break the rules of `using-di`. Do not copy or extend them: the look-ups with `DI.resolve()` in `authzOf()`.
`AccessController` in `authz-http` injects `AuthzDomains` instead.
