import { Singleton, Injectable } from "@spinajs/di";
import { Config } from "@spinajs/configuration";
import { Logger, Log, PerfSink, IPerfMetric, IPerfRollup } from "@spinajs/log-common";

const STATEMENT_SUFFIX = "${?statement} - ${statement}${/statement}";
const SPAN_FAILED = "${metricName} failed after ${duration}ms" + STATEMENT_SUFFIX;
const SPAN_SLOW = "Slow ${metricName}: ${duration}ms" + STATEMENT_SUFFIX;
const SPAN = "${metricName}: ${duration}ms" + STATEMENT_SUFFIX;
const COUNTER = "${metricName}=${value}";
const ROLLUP = "perf rollup${?requestId} [${requestId}]${/requestId}: ${summary}";

/**
 * Default {@link PerfSink}: renders perf measurements as structured log entries
 * through the normal targets/filters/rules pipeline, on a dedicated `perf`
 * logger. Spans over their per-name threshold log at `warn`; under-threshold
 * spans log at `trace` ( kept for on-demand visibility, cheaply gated out when
 * trace routing is off ). Rollups log one `info` line.
 */
@Singleton()
@Injectable(PerfSink)
export class LogMetricSink extends PerfSink {
  @Logger("perf")
  protected Log!: Log;

  @Config("logger.perf.enabled")
  protected Enabled!: boolean;

  @Config("logger.perf.thresholds")
  protected Thresholds!: Record<string, number> & { default: number };

  @Config("logger.perf.overThresholdLevel")
  protected OverLevel!: "warn" | "error" | "info" | "debug" | "trace";

  @Config("logger.perf.underThresholdLevel")
  protected UnderLevel!: "warn" | "error" | "info" | "debug" | "trace";

  @Config("logger.perf.logCounters")
  protected LogCounters!: boolean;

  @Config("logger.perf.sqlMaxLength")
  protected SqlMaxLength!: number;

  /**
   * Emit a log entry for spans that came in UNDER their threshold.
   *
   *  - `false` ( default ) never; a bare `orm.query: 15.2ms` says nothing actionable
   *    and a single request produces hundreds of them,
   *  - `true` for every metric,
   *  - a list of metric names to trace just those, eg. `['orm.query']` for a full db
   *    query trace without dragging in `email.send` and `template.*`, which share
   *    this same logger.
   *
   * Over-threshold and failed spans are always logged regardless of this setting,
   * and the measurements themselves are never affected - they still reach every
   * other sink and the per-request rollup. This only controls per-span log lines.
   */
  @Config("logger.perf.logUnderThreshold")
  protected LogUnderThreshold!: boolean | string[];

  private logsUnderThreshold(name: string): boolean {
    const setting = this.LogUnderThreshold;
    return Array.isArray(setting) ? setting.includes(name) : setting;
  }

  private thresholdFor(name: string): number {
    return this.Thresholds[name] ?? this.Thresholds.default;
  }

  /**
   * Renders the statement into the message. The `sql` field is already attached to
   * the entry, but most console layouts print only `${message}`, so
   * "Slow orm.query: 251.1ms" on its own gives no way to tell WHICH query it was.
   *
   * Bindings are deliberately left out of the message - they routinely hold
   * passwords, tokens and personal data. They stay in the structured fields, where a
   * target can opt into them.
   */
  private statementOf(fields: Record<string, unknown>): string | undefined {
    const sql = fields.sql;

    if (typeof sql !== "string" || sql.trim().length === 0) {
      return undefined;
    }

    const flattened = sql.replace(/\s+/g, " ").trim();
    const max = this.SqlMaxLength;
    return flattened.length > max ? `${flattened.slice(0, max)}...` : flattened;
  }

  public collect(metric: IPerfMetric): void {
    if (!this.Enabled) return;

    if (metric.kind === "span") {
      const dur = metric.durationMs ?? 0;
      // `metric.fields` already carries `error` for a failed span ( set by the
      // facade ), so the log's error serializer runs when this object is logged.
      const fields = { durationMs: dur, ...(metric.labels ?? {}), ...(metric.fields ?? {}) };
      const spanFields = { ...fields, metricName: metric.name, duration: dur.toFixed(1), statement: this.statementOf(fields) };

      if (metric.error !== undefined) {
        this.emitAt("error", SPAN_FAILED, spanFields);
        return;
      }

      const threshold = this.thresholdFor(metric.name);
      const slow = threshold > 0 && dur >= threshold;

      if (!slow && !this.logsUnderThreshold(metric.name)) {
        return;
      }

      const level = slow ? this.OverLevel : this.UnderLevel;
      this.emitAt(level, slow ? SPAN_SLOW : SPAN, spanFields);
      return;
    }

    if (this.LogCounters && (metric.kind === "counter" || metric.kind === "value")) {
      this.emitAt("trace", COUNTER, { ...(metric.labels ?? {}), metricName: metric.name, value: metric.value });
    }
  }

  public onScopeEnd(rollup: IPerfRollup): void {
    if (!this.Enabled) return;
    const parts = Object.entries(rollup.byName)
      .map(([n, e]) => `${n} x${e.count} ${e.totalMs.toFixed(0)}ms`)
      .join(", ");
    this.emitAt("info", ROLLUP, {
      requestId: rollup.requestId,
      totalMs: rollup.totalMs,
      byName: rollup.byName,
      ...(rollup.labels ?? {}),
      summary: parts || "no measurements",
    });
  }

  /**
   * Emit through the log's MERGING-OBJECT form ( fields object FIRST, then the
   * message string ) so the structured variables ( durationMs, labels, sql,
   * error ) are attached to the entry. The `@spinajs/log` API treats a trailing
   * object as a printf argument, so passing fields last would silently drop
   * them. See the `warn(fields, message?)` overload on the `Log` base class.
   */
  private emitAt(level: string, template: string, fields: Record<string, unknown>): void {
    switch (level) {
      case "error":
        this.Log.error(fields, template);
        break;
      case "warn":
        this.Log.warn(fields, template);
        break;
      case "info":
        this.Log.info(fields, template);
        break;
      case "debug":
        this.Log.debug(fields, template);
        break;
      default:
        this.Log.trace(fields, template);
        break;
    }
  }
}
