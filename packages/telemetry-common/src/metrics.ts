import { isDeepStrictEqual } from 'node:util';
import { Injectable, Singleton } from '@spinajs/di';
import * as client from 'prom-client';
import { Counter, Gauge, Histogram, Registry, Summary } from 'prom-client';

/**
 * Kind of a prom-client metric.
 */
export type MetricType = 'counter' | 'gauge' | 'histogram' | 'summary';

/**
 * Declarative description of a single prom-client metric.
 */
export interface MetricDef {
  name: string;
  help: string;
  type: MetricType;
  labelNames?: string[];

  /**
   * Histogram bucket boundaries. Only meaningful for `type: 'histogram'`.
   */
  buckets?: number[];

  /**
   * Quantiles to track. Only meaningful for `type: 'summary'`.
   * Defaults to prom-client's own defaults when omitted.
   */
  percentiles?: number[];
}

/**
 * Any concrete prom-client metric produced by {@link Metrics.defineMetrics}.
 */
export type AnyMetric = Counter<string> | Gauge<string> | Histogram<string> | Summary<string>;

/**
 * Typed map of metric name -> constructed prom-client metric.
 */
export type MetricMap<T extends AnyMetric = AnyMetric> = Record<string, T>;

function sameDefinition(a: MetricDef, b: MetricDef): boolean {
  const shape = ({ type, labelNames = [], buckets, percentiles }: MetricDef) => [type, labelNames, buckets, percentiles];
  return a === b || isDeepStrictEqual(shape(a), shape(b));
}

/**
 * Thin `@Singleton()` wrapper over a private prom-client {@link Registry}.
 *
 * Deliberately does NOT use prom-client's global default registry so that
 * repeated init in tests ( and multiple SpinaJS apps in one process ) stay
 * isolated. Provides a declarative factory for building metric sets and an
 * async Prometheus text renderer.
 */
@Singleton()
@Injectable()
export class Metrics {
  /** What each metric was built from. Static, because a subclass may give several instances one registry. */
  private static readonly definitions = new WeakMap<AnyMetric, MetricDef>();

  protected registry: Registry;
  protected defaultsCollected = false;

  constructor() {
    this.registry = new client.Registry();
  }

  /**
   * The private registry backing this service.
   */
  public getRegistry(): Registry {
    return this.registry;
  }

  /**
   * The metrics that `defs` describe, registered against this service's registry.
   *
   * Each metric name is prefixed with `${prefix}_`. A metric that exists with the
   * same type, labels, buckets and percentiles is returned with its values, so
   * a package calls this whenever it needs its metrics. A name that is taken by
   * another definition throws. If any definition fails, the registry is
   * restored to its state before the call.
   *
   * @param prefix - metric-name prefix ( e.g. `http` -> `http_requests_total` )
   * @param defs - the metrics to return, built on the first call
   * @returns a map keyed by the ( unprefixed ) definition name
   */
  public defineMetrics(prefix: string, defs: MetricDef[]): MetricMap {
    const map: MetricMap = {};
    const built: string[] = [];

    try {
      for (const def of defs) {
        const name = `${prefix}_${def.name}`;

        const existing = this.registry.getSingleMetric(name) as AnyMetric | undefined;
        if (existing) {
          const known = Metrics.definitions.get(existing);
          if (!known || !sameDefinition(known, def)) {
            throw new Error(`metric '${name}' is already registered with another definition ( type, labels, buckets or percentiles )`);
          }
          map[def.name] = existing;
          continue;
        }
        built.push(name);

        const common = {
          name,
          help: def.help,
          labelNames: def.labelNames ?? [],
          registers: [this.registry],
        };

        let metric: AnyMetric;
        switch (def.type) {
          case 'counter':
            metric = new client.Counter(common);
            break;
          case 'gauge':
            metric = new client.Gauge(common);
            break;
          case 'histogram':
            metric = new client.Histogram({
              ...common,
              buckets: def.buckets ?? client.linearBuckets(1, 1, 10),
            });
            break;
          case 'summary':
            metric = new client.Summary({
              ...common,
              ...(def.percentiles ? { percentiles: def.percentiles } : {}),
            });
            break;
          default:
            throw new Error(`unknown metric type '${String(def.type)}' for metric '${name}'`);
        }

        Metrics.definitions.set(metric, def);
        map[def.name] = metric;
      }
    } catch (err) {
      // All-or-nothing: drop what this call built. By name, because prom-client registers a histogram or summary
      // before it refuses the label `le` or `quantile`.
      for (const name of built) {
        this.registry.removeSingleMetric(name);
      }
      throw err;
    }

    return map;
  }

  /**
   * Register the default process/heap/cpu/event-loop metrics against this
   * ( non-global ) registry. Calling it again is a no-op.
   */
  public collectDefault(): void {
    if (this.defaultsCollected) {
      return;
    }
    this.defaultsCollected = true;
    client.collectDefaultMetrics({ register: this.registry });
  }

  /**
   * Render the registry as Prometheus exposition text.
   *
   * prom-client 14's `Registry.metrics()` is ASYNC — this awaits it.
   */
  public async render(): Promise<string> {
    return this.registry.metrics();
  }

  /**
   * The Prometheus exposition `Content-Type` for the `/metrics` response.
   */
  public contentType(): string {
    return this.registry.contentType;
  }
}
