import 'mocha';
import { expect } from 'chai';
import _ from 'lodash';
import { Configuration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { AsyncService, Autoinject, DI, Injectable, Singleton } from '@spinajs/di';
import { Perf, PerfSink } from '@spinajs/log';
import type { IPerfMetric } from '@spinajs/log';

import { Metrics, TELEMETRY_CONFIGURATION_SCHEMA, TelemetryBootstrapper } from '../src/index.js';

/** Fills its data in `resolve()` only, like the real Configuration, which boots after the bootstrappers ran. */
class LateConfiguration extends Configuration {
  public data: Record<string, unknown> = {};

  public get RootConfig(): IConfigLike {
    return this.data as unknown as IConfigLike;
  }
  public get<T>(path: string[] | string, defaultValue?: T): T {
    return _.get(this.data, path, defaultValue) as T;
  }
  public set(path: string[] | string, value: unknown): void {
    _.set(this.data, path, value);
  }
  public merge(): void {}
  public async mergeSource(): Promise<void> {}
  public async load(): Promise<void> {}
  protected onLoad(): unknown {
    return undefined;
  }

  public async resolve(): Promise<void> {
    this.data = { telemetry: { collectDefaultMetrics: true } };
    await super.resolve();
  }
}

@Singleton()
@Injectable()
class Outbox extends AsyncService {
  public readonly names: string[] = [];
}

@Singleton()
class OutboxSink extends PerfSink {
  @Autoinject(Outbox)
  protected Outbox!: Outbox;

  public collect(metric: IPerfMetric): void {
    this.Outbox.names.push(metric.name);
  }
}

class BrokenSink extends PerfSink {
  constructor() {
    super();
    throw new Error('no collector address');
  }

  public collect(): void {}
}

describe('telemetry bootstrappers with a Configuration that is not resolved yet', () => {
  beforeEach(() => {
    DI.clearCache();
    DI.register(LateConfiguration).as(Configuration);
  });

  afterEach(() => {
    DI.unregister(LateConfiguration);
    DI.unregister(OutboxSink);
    DI.unregister(BrokenSink);
    DI.clearCache();
    Perf.refreshSinks();
  });

  it('TelemetryBootstrapper collects the default metrics', async () => {
    await DI.resolve(TelemetryBootstrapper).bootstrap();
    const text = await DI.get(Metrics)!.render();
    expect(text).to.contain('process_cpu_user_seconds_total');
  });

  it('TelemetryBootstrapper registers the telemetry configuration schema', async () => {
    await DI.resolve(TelemetryBootstrapper).bootstrap();
    expect(DI.RootContainer.Cache.get('__configurationSchema__', false) ?? []).to.include(TELEMETRY_CONFIGURATION_SCHEMA);
  });

  it('TelemetryBootstrapper builds a sink with an async dependency before the first measurement', async () => {
    DI.register(OutboxSink).as(PerfSink);
    await DI.resolve(TelemetryBootstrapper).bootstrap();

    expect(await Perf.measure('report.build', () => Promise.resolve(7))).to.eq(7);
    expect(DI.get(Outbox)?.names).to.deep.eq(['report.build']);
  });

  it('TelemetryBootstrapper fails for a sink that cannot be built', async () => {
    DI.register(BrokenSink).as(PerfSink);
    const error = await DI.resolve(TelemetryBootstrapper).bootstrap().then(() => null, (e: unknown) => e);

    expect(String((error as Error | null)?.message)).to.contain('no collector address');
  });
});
