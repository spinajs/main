import { BasePath, BaseController, Get, Query, Ok, Req, ServiceUnavailable } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { Autoinject, Container, type IContainer } from '@spinajs/di';
import { bootedManifestOf, Config } from '@spinajs/configuration';
import { BadRequest } from '@spinajs/exceptions';

import { TelemetryStore } from './../store.js';
import { InMemoryPerfSink } from './../InMemoryPerfSink.js';
import { HealthCheckRunner, withoutErrorDetail } from './../health.js';
import type { IHealthReport, IReadyReport } from './../health.js';

// Importing the DTO barrel runs the @Schema decorators, which is what makes the
// response schemas resolvable by name in the generated OpenAPI document.
import './../dto/index.js';

// A slot naming a policy class (`PublicPolicy` for the probes) needs that class
// registered, and only an import does it: the directory scan mounts this
// controller without the package barrel. An unregistered name fails the route's
// registration.
import './../policies/PublicPolicy.js';
import { TelemetryAccess, TelemetryAccessPolicy } from './../policies/TelemetryAccessPolicy.js';

// Found by a directory scan after boot, where TelemetryBootstrapper may never run: the schema module registers itself.
import './../schema.js';

/**
 * JSON telemetry API. Machine-facing — consumed by dashboards, uptime monitors
 * and orchestrator probes.
 *
 * The prometheus scrape endpoint deliberately lives on its own controller at
 * the bare `/metrics` path, not under this prefix.
 */
@BasePath('telemetry')
export class TelemetryController extends BaseController {
  @Autoinject(TelemetryStore)
  protected Store: TelemetryStore;

  @Autoinject(InMemoryPerfSink)
  protected PerfSink: InMemoryPerfSink;

  @Autoinject(HealthCheckRunner)
  protected Health: HealthCheckRunner;

  @Config('telemetry.health.version')
  protected Version: string;

  @Autoinject(Container)
  protected Container: IContainer;
  protected ProbeDetail: TelemetryAccessPolicy;

  public async resolve() {
    // Resolved before the routes register, so a slot that cannot be honoured fails registration like the route slots do.
    this.ProbeDetail = await this._container.resolve(TelemetryAccessPolicy, ['probeDetail']);
    await super.resolve();
  }

  /**
   * Lifetime request statistics plus the rolling timeline.
   *
   * @returns {StatsResponse} Lifetime stats and the per-bucket timeline
   * @response 401 No valid credentials (by default the telemetry token in x-metrics-token or Authorization: Bearer)
   * @response 403 The caller lacks the permission telemetry.auth.permissions names for this endpoint
   */
  @Get('stats')
  @TelemetryAccess('stats')
  public async getStats() {
    const stats = this.Store.RequestStats;

    // Rates are not maintained on the hot path — they are derived here, over the
    // whole collection window, or `req_rate` / `err_rate` would always read 0.
    stats.updateRates(Date.now() - this.Store.StartedAt);

    return new Ok({
      all: stats.toJSON(),
      timeline: this.Store.Timeline.toJSON(Date.now()),
    });
  }

  /**
   * The rolling timeline alone, with each bucket annotated with the wall-clock
   * window it covers so consumers do not have to reverse the bucket key.
   *
   * @param buckets - how many of the most recent buckets to return; all of them when omitted
   * @returns {TimelineResponse} The annotated timeline
   * @response 400 `buckets` was not a positive integer
   * @response 401 No valid credentials (by default the telemetry token in x-metrics-token or Authorization: Bearer)
   * @response 403 The caller lacks the permission telemetry.auth.permissions names for this endpoint
   */
  @Get('timeline')
  @TelemetryAccess('timeline')
  public async getTimeline(@Query() buckets?: string) {
    const timeline = this.Store.Timeline;
    const snapshot = timeline.toJSON(Date.now());

    let keys = Object.keys(snapshot)
      .map((k) => Number(k))
      .sort((a, b) => a - b);

    // Only a genuinely ABSENT `buckets` means "all of them". An explicitly empty
    // `?buckets=` is a supplied value that is not a positive integer, so it is
    // rejected like every other invalid one rather than silently meaning "all".
    if (buckets !== undefined && buckets !== null) {
      // Taken as a string and parsed here rather than declared `number` and left
      // to the decorator's schema: a query value arrives as a string, and how the
      // framework coerces a non-numeric one ( `Number( 'abc' )` -> NaN, rejected
      // by the arg validator with a generic message ) is not something this
      // endpoint's contract should depend on.
      //
      // `Number( '' )` is 0, not NaN, so the empty string falls through to the
      // `count < 1` rejection below on its own.
      const count = Number(buckets);

      if (!Number.isInteger(count) || count < 1) {
        throw new BadRequest('buckets must be a positive integer');
      }

      // The most recent N — the tail of an ascending key order.
      keys = keys.slice(-count);
    }

    return new Ok({
      bucketMs: timeline.bucketMs,
      length: timeline.length,
      buckets: keys.map((key) => ({
        key,
        from: key * timeline.bucketMs,
        to: (key + 1) * timeline.bucketMs,
        stats: snapshot[String(key)],
      })),
    });
  }

  /**
   * Per method+route request breakdown.
   *
   * No percentiles — query them from prometheus against the `route`-labelled
   * `http_request_duration_ms` histogram, which carries the same label values.
   *
   * @returns {RoutesResponse} Per-route request statistics
   * @response 401 No valid credentials (by default the telemetry token in x-metrics-token or Authorization: Bearer)
   * @response 403 The caller lacks the permission telemetry.auth.permissions names for this endpoint
   */
  @Get('routes')
  @TelemetryAccess('routes')
  public async getRoutes() {
    return new Ok(this.Store.RouteStats.toJSON());
  }

  /**
   * Aggregated performance measurements collected through the `Perf` facade —
   * every `Perf.measure`, `@Measure`, `Perf.count` and `Perf.value` in the
   * process, including the ORM's `orm.query` spans.
   *
   * @returns {PerfResponse} Aggregated spans and events
   * @response 401 No valid credentials (by default the telemetry token in x-metrics-token or Authorization: Bearer)
   * @response 403 The caller lacks the permission telemetry.auth.permissions names for this endpoint
   */
  @Get('perf')
  @TelemetryAccess('perf')
  public async getPerf() {
    return new Ok(this.PerfSink.toJSON());
  }

  /**
   * Liveness. Runs no checks, so it can never be made slow or flaky by a
   * dependency — if this answers, the process is alive. The process fields
   * are shown only to a caller admitted by `telemetry.auth.policies.probeDetail`.
   *
   * @returns {HealthResponse} Process liveness information
   */
  @Get('health')
  @TelemetryAccess('health')
  public async getHealth(@Req() req: Request): Promise<Ok<IHealthReport>> {
    if (!(await this.seesProbeDetail(req, 'getHealth'))) {
      // Deploy checks read the hash without credentials, and it reveals none of the manifest's content.
      return new Ok({ status: 'up', manifest: bootedManifestOf(this.Container) });
    }

    const uptimeMs = Math.round(process.uptime() * 1000);

    return new Ok({
      status: 'up',
      startedAt: Date.now() - uptimeMs,
      uptimeMs,
      pid: process.pid,
      node: process.version,

      // omitted rather than reported as null when `telemetry.health.version` is unset
      ...(this.Version ? { version: this.Version } : {}),

      manifest: bootedManifestOf(this.Container),
    });
  }

  /**
   * Readiness. Runs every registered `HealthCheck`, each raced against
   * `telemetry.health.timeoutMs`. A check's `data.error` is shown only to a
   * caller admitted by `telemetry.auth.policies.probeDetail`.
   *
   * @returns {ReadyResponse} Overall readiness and the per-check results
   * @response 503 {ReadyResponse} At least one check is down ( or degraded, when `telemetry.health.failOnDegraded` is set )
   */
  @Get('ready')
  @TelemetryAccess('ready')
  public async getReady(@Req() req: Request): Promise<Ok<IReadyReport>> {
    const [full, detail] = await Promise.all([this.Health.run(), this.seesProbeDetail(req, 'getReady')]);
    const report = detail ? full : withoutErrorDetail(full);

    if (this.Health.isFailing(report.status)) {
      return new ServiceUnavailable(report);
    }

    return new Ok(report);
  }

  protected seesProbeDetail(req: Request, method: string): Promise<boolean> {
    return this.ProbeDetail.admits(req, this.Descriptor.Routes.get(method)!, this);
  }
}
