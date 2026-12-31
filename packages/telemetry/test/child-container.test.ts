import 'mocha';
import { expect } from 'chai';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import type { IMiddlewareContext } from '@spinajs/http';

import { TelemetryTestConfiguration } from './common.js';
import { Metrics, PromMetricSink, TelemetryBootstrapper, TelemetryMiddleware, TelemetryStore } from '../src/index.js';

class ChildConfiguration extends TelemetryTestConfiguration {
  public async load(): Promise<void> {
    await super.load();
    this.set('telemetry.collectDefaultMetrics', true);
    this.set('telemetry.http.enabled', false);
    this.set('telemetry.routes.enabled', false);
  }
}

describe('telemetry in a child container', () => {
  let child: IContainer;

  beforeEach(() => {
    DI.clearCache();
    child = DI.child({ isolateSingletons: true });
    child.register(ChildConfiguration).as(Configuration);
  });

  afterEach(async () => {
    await child.dispose();
    DI.clearCache();
  });

  it('counts requests and perf spans in the registry of the child', async () => {
    await child.resolve(Configuration);
    const middleware = await child.resolve(TelemetryMiddleware);
    const ctx = { req: { method: 'GET' }, res: { statusCode: 200 }, storage: {}, path: 'http:GET /child/:id' } as unknown as IMiddlewareContext;

    middleware.onBefore(ctx);
    middleware.onFinish({ ...ctx, aborted: false, settled: Promise.resolve({}) });
    child.resolve(PromMetricSink).collect({ name: 'child.span', kind: 'span', durationMs: 1 });

    const text = await child.resolve(Metrics).render();
    expect(text).to.contain('http_requests_total{method="GET",route="/child/:id",status="200"} 1');
    expect(text).to.contain('perf_span_duration_ms_count{name="child.span"} 1');
    expect(DI.get(Metrics), 'the root container builds no registry').to.not.be.ok;
  });

  it('takes the off switches from the configuration of the child', async () => {
    await child.resolve(Configuration);

    expect((await child.resolve(TelemetryMiddleware)).isEnabled()).to.eq(false);
    expect((await child.resolve(TelemetryStore)).RoutesEnabled).to.eq(false);
  });

  it('boots with the configuration of the child and loads none in the root container', async () => {
    await child.resolve(TelemetryBootstrapper).bootstrap();

    expect(await child.resolve(Metrics).render()).to.contain('process_cpu_user_seconds_total');
    expect(DI.get(Configuration)).to.not.be.ok;
    expect(DI.get(Metrics)).to.not.be.ok;
  });
});
