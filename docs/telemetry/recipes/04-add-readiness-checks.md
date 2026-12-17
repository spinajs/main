# Add readiness checks for your dependencies

Register one `HealthCheck` per dependency (database, message broker, downstream API). `GET /telemetry/ready` runs them all concurrently, each with a timeout, and answers 503 when one is down, so the load balancer or Kubernetes stops sending traffic until it recovers. `GET /telemetry/health` stays a cheap liveness answer that runs no check.

## When to use

- The app runs behind Kubernetes, a load balancer or an orchestrator that probes it.
- A replica that lost its database should leave rotation instead of answering 500s.
- Operators need one URL that says which dependency is failing and how slow it is.

## What you need

- Packages: `@spinajs/telemetry`, `@spinajs/di`.
- Each check module imported before the HTTP server starts.
- Background: [Health and readiness](../08-health-and-readiness.md).

## Steps

1. Subclass `HealthCheck`, give it a stable `Name`, and implement `check()`. Return `up`, `degraded` for a working but impaired dependency, `down` when the app cannot serve. A throw counts as `down`.
2. Decorate it with `@Injectable(HealthCheck)`; the runner collects every registered check.
3. Give the check its own timeout for calls that can hang: the runner stops waiting at `telemetry.health.timeoutMs`, but it cannot cancel the call.

```ts sample
import { Injectable } from '@spinajs/di';
import { HealthCheck } from '@spinajs/telemetry';
import type { IHealthResult } from '@spinajs/telemetry';

interface IDatabase {
  ping(signal: AbortSignal): Promise<void>;
}

interface IJobQueue {
  pending(): Promise<number>;
}

declare const db: IDatabase;
declare const jobs: IJobQueue;

@Injectable(HealthCheck)
export class DatabaseCheck extends HealthCheck {
  public Name = 'database';

  public async check(): Promise<IHealthResult> {
    const started = Date.now();
    await db.ping(AbortSignal.timeout(800));
    const ms = Date.now() - started;

    return ms > 300 ? { status: 'degraded', message: `slow ping: ${ms} ms`, data: { ms } } : { status: 'up', data: { ms } };
  }
}

@Injectable(HealthCheck)
export class JobBacklogCheck extends HealthCheck {
  public Name = 'job-backlog';

  public async check(): Promise<IHealthResult> {
    const pending = await jobs.pending();
    if (pending > 10_000) return { status: 'down', message: 'backlog over 10000', data: { pending } };
    if (pending > 1_000) return { status: 'degraded', data: { pending } };
    return { status: 'up', data: { pending } };
  }
}
```

4. Tune the probe and report the release:

```ts sample
// src/config/telemetry.ts
export default {
  telemetry: {
    health: {
      timeoutMs: 1000,
      failOnDegraded: false,
      version: process.env.APP_VERSION,
    },
  },
};
```

5. Point the orchestrator at the two endpoints. Both are public by default, because probes cannot send a token.

```yaml
livenessProbe:
  httpGet: { path: /telemetry/health, port: 8080 }
  periodSeconds: 10
readinessProbe:
  httpGet: { path: /telemetry/ready, port: 8080 }
  periodSeconds: 5
  timeoutSeconds: 2
```

A degraded database with a healthy backlog answers 200, because the worst status is `degraded`:

```jsonc
// GET /telemetry/ready -> 200
{
  "status": "degraded",
  "checks": [
    { "name": "database", "status": "degraded", "message": "slow ping: 412 ms", "data": { "ms": 412 }, "durationMs": 413 },
    { "name": "job-backlog", "status": "up", "data": { "pending": 37 }, "durationMs": 2 }
  ]
}
```

## How it works

- `HealthCheckRunner` is a singleton that gets every `HealthCheck` through `@Autoinject(HealthCheck)`. `run()` starts all checks at once and races each against `telemetry.health.timeoutMs` (default `2000`). A throw becomes a `down` line reading `the check threw`, and the thrown error goes to the `telemetry` log; a timeout becomes a `down` line reading `health check timed out after <n>ms`. A check's `data.error` is left out for a caller without `telemetry:read`.
- The overall status is the worst line: `down` beats `degraded` beats `up`. `down` answers 503 (`ServiceUnavailable`); `degraded` answers 503 only with `telemetry.health.failOnDegraded: true`. The body is the report either way.
- `/telemetry/health` returns the status and the hash of the manifest the app booted from; uptime, pid, Node version and `version` (when set) only to a caller holding `telemetry:read`. It never touches a dependency, so a slow database cannot get the pod restarted.

See [Health and readiness](../08-health-and-readiness.md) for the full flow.

## Variations

- **Some dependencies are informational.** Replace the runner so a check named in a list still reports but does not count toward the overall status; the full sample is in [Health and readiness](../08-health-and-readiness.md#healthcheckrunner-ignore-optional-dependencies).
- **Take the pod out on `degraded` too.** `telemetry.health.failOnDegraded: true`.
- **Keep the probes off the public internet.** Name a policy of your own in `telemetry.auth.policies.health` and `.ready`, eg. a cluster-network allowlist; see [Control who reads telemetry](06-control-access.md).
- **Keep probe traffic out of the latency numbers.** Probes every few seconds pull the average down; see [Track latency, errors and Apdex per route](05-track-latency-and-apdex.md#variations).

## Pitfalls

- **A check module imported after the server started is never run.** The runner is a singleton and gets the list once, when `TelemetryController` is built. Import every check from the app entry.
- **A timed-out check keeps running** in the background; only its result is dropped. Without its own timeout, a hanging call piles up one pending promise per probe.
- **A status outside `up`, `degraded`, `down` counts as `down`.** `'UNHEALTHY'` from a JavaScript caller fails readiness; the report line keeps the string it returned, so you can spot it.
- **Liveness must not check dependencies.** A liveness probe that fails on a database outage restarts every pod at once. Keep it on `/telemetry/health`.
- **Keep `timeoutMs` below the probe's `timeoutSeconds`**, or the orchestrator gives up before the report arrives.

## See also

- [Health and readiness](../08-health-and-readiness.md)
- [Endpoints and OpenAPI](../09-endpoints-and-openapi.md)
- [Control who reads telemetry](06-control-access.md)
