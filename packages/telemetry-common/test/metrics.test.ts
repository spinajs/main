import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';

// Deliberately imported from THIS package, not from `@spinajs/telemetry`: the point of the
// extraction is that the metric abstraction stands on its own, with `@spinajs/di` and prom-client
// as its only dependencies. A test that reached through `@spinajs/telemetry` would prove nothing
// about that, because it would drag in http / log / validation / configuration.
import { Metrics } from '../src/index.js';
import type { Counter, MetricDef } from '../src/index.js';

describe('Metrics ( telemetry-common )', () => {
  afterEach(() => DI.clearCache());

  it('is a DI singleton, so every consumer writes into one registry', () => {
    expect(DI.resolve(Metrics)).to.equal(DI.resolve(Metrics));
  });

  it('defineMetrics prefixes names and registers against the private registry', async () => {
    const m = DI.resolve(Metrics);
    const map = m.defineMetrics('unit', [
      { name: 'things_total', help: 'things', type: 'counter', labelNames: ['kind'] },
      { name: 'size', help: 'size', type: 'gauge', labelNames: ['kind'] },
      { name: 'seconds', help: 'seconds', type: 'histogram', labelNames: ['kind'], buckets: [0.1, 1] },
    ]);

    (map['things_total'] as any).inc({ kind: 'a' }, 2);
    (map['size'] as any).set({ kind: 'a' }, 7);
    (map['seconds'] as any).observe({ kind: 'a' }, 0.5);

    const out = await m.render();

    expect(out).to.contain('unit_things_total{kind="a"} 2');
    expect(out).to.contain('unit_size{kind="a"} 7');
    expect(out).to.contain('unit_seconds_count{kind="a"} 1');
  });

  it('never touches prom-client\'s global default registry', async () => {
    const a = DI.resolve(Metrics);
    a.defineMetrics('iso', [{ name: 'only_here', help: 'h', type: 'counter' }]);

    DI.clearCache();

    // A second service owns a second registry — repeated init in tests, or two SpinaJS apps in
    // one process, must not collide on an already-registered metric name.
    const b = DI.resolve(Metrics);
    expect(b).to.not.equal(a);
    expect(await b.render()).to.not.contain('iso_only_here');
    expect(() => b.defineMetrics('iso', [{ name: 'only_here', help: 'h', type: 'counter' }])).to.not.throw();
  });

  it('returns the existing metrics, with their values, when a set is defined twice', async () => {
    const m = DI.resolve(Metrics);
    const defs = (): MetricDef[] => [
      { name: 'orders_total', help: 'h', type: 'counter', labelNames: [] },
      { name: 'seconds', help: 'h', type: 'histogram', buckets: [1, 2] },
    ];
    const first = m.defineMetrics('dup', defs());
    (first['orders_total'] as Counter<string>).inc();

    const second = m.defineMetrics('dup', defs());

    expect(second['orders_total']).to.equal(first['orders_total']);
    expect(second['seconds']).to.equal(first['seconds']);
    expect(await m.render()).to.contain('dup_orders_total 1');
  });

  it('refuses a taken name with another type, labels, buckets or percentiles and keeps the first metric', () => {
    const m = DI.resolve(Metrics);
    const histogram: MetricDef = { name: 'h', help: 'h', type: 'histogram', buckets: [1, 2] };
    const summary: MetricDef = { name: 's', help: 'h', type: 'summary', percentiles: [0.5] };
    const first = m.defineMetrics('taken', [histogram, summary]);

    for (const other of [{ ...histogram, type: 'gauge' as const }, { ...histogram, labelNames: ['country'] }, { ...histogram, buckets: [1, 3] }, { ...summary, percentiles: [0.9] }]) {
      expect(() => m.defineMetrics('taken', [{ name: 'new', help: 'h', type: 'gauge' }, other])).to.throw(/already registered with another definition/);
    }

    expect(m.getRegistry().getSingleMetric('taken_h')).to.equal(first['h']);
    expect(m.getRegistry().getSingleMetric('taken_s')).to.equal(first['s']);
    expect(m.getRegistry().getSingleMetric('taken_new')).to.equal(undefined);
  });

  it('builds the set again after the registry was cleared', () => {
    const m = DI.resolve(Metrics);
    const def: MetricDef = { name: 'x', help: 'h', type: 'gauge' };
    const first = m.defineMetrics('cleared', [def]);
    m.getRegistry().clear();

    const second = m.defineMetrics('cleared', [def]);

    expect(second['x']).to.not.equal(first['x']);
    expect(m.getRegistry().getSingleMetric('cleared_x')).to.equal(second['x']);
  });

  it('finds the metrics of an earlier instance that shares its registry', () => {
    const shared = DI.resolve(Metrics).getRegistry();
    class SharedRegistryMetrics extends Metrics {
      constructor() {
        super();
        this.registry = shared;
      }
    }
    const def: MetricDef = { name: 'x', help: 'h', type: 'gauge' };

    expect(new SharedRegistryMetrics().defineMetrics('shared', [def])['x']).to.equal(new SharedRegistryMetrics().defineMetrics('shared', [def])['x']);
  });

  it('collectDefault can be called twice', () => {
    const m = DI.resolve(Metrics);
    m.collectDefault();
    expect(() => m.collectDefault()).to.not.throw();
  });

  it('a failing defineMetrics leaves the registry as it was', async () => {
    const m = DI.resolve(Metrics);
    const first = m.defineMetrics('atomic', [{ name: 'a', help: 'a', type: 'counter' }]);
    (first['a'] as any).inc(3);

    expect(() =>
      m.defineMetrics('atomic', [
        { name: 'b', help: 'b', type: 'counter' },
        { name: 'a', help: 'a', type: 'counter' },
        { name: 'c', help: 'c', type: 'bogus' as any },
      ]),
    ).to.throw(/unknown metric type/);

    const out = await m.render();
    expect(out).to.not.contain('atomic_b');
    expect(out).to.contain('atomic_a 3');
  });

  it('drops a histogram that prom-client registers before it refuses the label le', async () => {
    const m = DI.resolve(Metrics);

    expect(() => m.defineMetrics('late', [{ name: 'a', help: 'a', type: 'histogram', labelNames: ['le'] }])).to.throw('le is a reserved label keyword');

    expect(await m.render()).to.not.contain('late_a');
  });
});
