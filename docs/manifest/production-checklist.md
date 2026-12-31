# Production checklist

**Ten checks before the first deploy.**

Each item names a setting or a CI step, why it matters, and the page that explains it. Work through the list once per app, and again when the pipeline changes.

## Build

- [ ] **Boot in `require` mode.** Set `SPINAJS_MANIFEST_MODE=require` in the runtime image, so the app loads only what the reviewed manifest lists, and a missing or edited manifest fails the boot. It does not notice source changes made after the build: build the manifest in the same job as the image. [Why](../build-to-running-app.md#off-prefer-or-require)
- [ ] **`spinajs doctor` is clean in CI.** Run `spinajs doctor --format github` on every pull request; it exits 1 on a rule of severity `error`. [Why](../compiler/doctor.md)
- [ ] **The manifest diff gates the pull request.** `spinajs manifest:diff <base> <head> --fail-on breaking` fails the job on a breaking change to routes, schemas or permissions. [Why](diff-and-ci.md)

## Security

- [ ] **Every open route is open on purpose.** Doctor reports no HTTP002 (a route with no `@Access`, `@Policy`, `@AllowAnonymous` or `@Public`) and no HTTP006 (`@Public` next to a guard). HTTP006 is a warning: run doctor with `--fail-on warning` to fail on it. [Why](../http/13-policies.md#publicreason-a-route-that-is-open-on-purpose)
- [ ] **Trusted proxies are set.** Behind a load balancer, list the proxies in front of the app in `http.trustProxy`. Without it the client address is the proxy's, so rate limits and the access log see one client. [Why](../http/17-client-ip-and-trust-proxy.md)

## Data

- [ ] **The release checks the migrations.** Run `spinajs migrate-status --env production` in the release pipeline. It only reads, and exits 1 while a migration is pending or failed. [Why](../orm-cli/03-migration-status.md)

## Operations

- [ ] **Probes are wired.** The liveness probe calls `/telemetry/health`, the readiness probe `/telemetry/ready`, and each dependency the app cannot serve without has a `HealthCheck`. [Why](deploying.md#health-and-readiness)
- [ ] **Shutdown fits the kill timeout.** `SIGTERM` calls `HttpServer.stop()`, and `http.shutdownTimeout` (default `10000` ms) is below the orchestrator's kill timeout. [Why](deploying.md#graceful-shutdown)

## Observability

- [ ] **Traces reach your collector.** Set `otel.enabled: true` and `otel.endpoint` to your collector's OTLP/HTTP traces URL, or `OTEL_EXPORTER_OTLP_ENDPOINT` to its base URL (the default is `http://localhost:4318`). Credentials go in `OTEL_EXPORTER_OTLP_TRACES_HEADERS`. [Why](../telemetry-otel/01-tracing-service.md)
- [ ] **Request ids reach the logs.** Every answer carries `x-request-id` and `traceparent`, and `@spinajs/log` adds the request's ids to each log line. Let the proxy pass an inbound `traceparent` through, so one trace covers both. [Why](../http/19-request-storage-and-tracing.md)

## The checks as CI steps

The build checks run on every pull request; `migrate-status` runs in the release job, with the configuration of the production database. `npm run build` compiles the app first, because `spinajs build` reads `lib/`. `base.manifest.json` is the manifest of the target branch, built the same way ([Adopting it in your app](diff-and-ci.md#adopting-it-in-your-app)).

```sh title="ci"
npm ci
npm run build
APP_ENV=production npx spinajs build --fail-on-warning
npx spinajs doctor --format github
npx spinajs manifest:diff base.manifest.json app.manifest.json \
  --fail-on breaking --out diff.md
npx spinajs migrate-status --env production
```

Every flag is listed in the [command reference](../cli/08-command-reference.md).

> [!NOTE]
> Not on this list: process management (restarts, replicas, resource limits) and the database itself (backups, users, connection limits). They belong to the platform the app runs on.

## Related

- [Deploying a manifest-built app](deploying.md): the image build, environment variables, probes and shutdown.
- [Manifest diff and CI](diff-and-ci.md): the diff, what counts as breaking, a CI recipe.
- [spinajs doctor](../compiler/doctor.md): every rule and its severity.
