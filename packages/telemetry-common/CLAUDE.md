# @spinajs/telemetry-common

For editing this package. Behaviour and API: [docs/telemetry-common/README.md](../../docs/telemetry-common/README.md).

## Test

From `packages/telemetry-common`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/metrics.test.ts --grep "<name>" --bail`.

## Invariants

- **Dependencies are `@spinajs/di` and `prom-client` only.** `@spinajs/orm` publishes metrics through this package and
  must not pull in http, log or configuration.
- **Never prom-client's global registry.** Every metric gets `registers: [this.registry]`; without it prom-client
  writes to the global one, and `render()` does not show the metric.
- **`defineMetrics` is all or nothing.** A failing definition removes what the call built.
- **`defineMetrics` runs on every recording.** `orm`, `http-socket` and `scheduler` call it each time they need their
  metrics, so a call for a set that exists must stay a few map reads.
- **One `Metrics` class.** `@spinajs/telemetry` re-exports it. Do not declare one there: `/metrics` has to serve the
  registry that `orm` and the other packages write to.

## Where a change reaches further

- **Changing how names, resets or re-definition work** affects the metric sets of `orm`, `http-socket`, `scheduler` and
  `telemetry`.
- **The major version of `prom-client`** must match `packages/telemetry/package.json`, which builds and casts the same
  metric classes.
- A new package with metrics adds its prefix to the tables in `docs/telemetry-common/README.md` and
  `02-metric-definitions.md`.
