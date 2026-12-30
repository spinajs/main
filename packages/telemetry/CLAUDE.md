# @spinajs/telemetry

For editing this package. Behaviour and API: [docs/telemetry/README.md](../../docs/telemetry/README.md).

Every request passes through the middleware, and two endpoints are public: a mistake slows or fails all requests,
fills Prometheus with series, or shows internals to an anonymous caller.

## Test

From `packages/telemetry`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/middleware.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs. Nothing needs a live service.

- `test/support/app.ts` has `startApp()` and `stopApp()`: a server on a free port with `common.ts` as its configuration.
  Never add a controllers directory in one suite: the scan is kept for the life of the process.
- `DI.clearCache()` drops the error map and the `@Schema` map, which no import restores. `support/app.ts` and
  `openapi.test.ts` put them back; without that a 401 becomes a 500 and the document loses its response types.
- `test/controller-scan-hooks.test.ts` and `policy-registration.test.ts` start child processes and are slow.

## Invariants

- **Telemetry never breaks a request.** Every step of `TelemetryMiddleware` is guarded, and the start time is stored
  only after the in-flight gauge went up: `onFinish` lowers the gauge for exactly the requests that have it.
- **No label or map key comes from the client.** `routeLabel()` answers `UNMATCHED_ROUTE`, never the raw path, and
  `RouteStats` and `InMemoryPerfSink` stop at a configured size. (`unmatched-route-label.test.ts`)
- **The public probes give nothing away.** A thrown check goes to the log, the body gets `THREW_MESSAGE`. `data.error`
  and the process fields need the `probeDetail` slot. (`public-probe-detail.test.ts`) `withoutErrorDetail()` removes
  only `data.error`: every new field of a check's report is public until you remove it there too.
- **Liveness runs no check**, or a slow database restarts every pod. Readiness races each check against a timeout.
- **The scrape token is not an authenticated user.** Its entries in `authz.http.services` have `authenticated: false`;
  without it the token opens every `IsAuthenticated` route of the application. (`scrape-token-scope.test.ts`)
- **The controllers must work without the package entry.** The directory scan imports only their files, so a policy,
  schema or DTO module that registers itself needs a side-effect import in the controller that uses it.

## Where a change reaches further

- **Metric and label names are data in customers' dashboards and alerts.** Renaming one is a breaking change that no
  test of an application finds.
- **A new endpoint** needs its key in three places of `schema.ts` (`auth.policies`, `auth.permissions`, `endpoints`),
  `@TelemetryAccess('<key>')`, a DTO with `@Schema`, and the tables in `docs/telemetry` 01, 09 and 10. `http-swagger`
  finds the DTO by the class name in the JSDoc `@returns {Name}`; a wrong name gives an untyped answer, not an error.
  An action whose returns differ in their fields declares its return type; otherwise the manifest publishes only the
  common fields.
- **A field of `IRequestStatsSnapshot`** is repeated in `schemas/RequestStatsSnapshot.schema.ts`.
- **`Metrics` belongs to `telemetry-common`**, and the major version of `prom-client` must match its `package.json`.
- **The slot rules live in `authz-http`** (`SlotAccessPolicy`, `SlotAccessContributor`). A rule for every slot goes
  there.

## Old patterns

They break the rules of `using-di`, `using-configuration` and `using-http`. Do not copy or extend them: the look-ups in
the root container in `middleware.ts`, `store.ts`, `PromMetricSink.ts`, `bootstrap.ts` and `service-token.ts`; the
module-level `bridged` set there; the untyped `START_KEY` in `req.storage`; `buckets` parsed by hand in `getTimeline()`.
