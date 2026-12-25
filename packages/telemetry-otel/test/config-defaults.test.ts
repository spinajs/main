import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { Configuration, FrameworkConfiguration, InvalidConfiguration, registerConfigurationSchema } from '@spinajs/configuration';

import { METRICS_CONFIGURATION_SCHEMA, OTEL_CONFIGURATION_SCHEMA } from '../src/index.js';

const DEFAULTS = {
  otel: {
    enabled: false,
    endpoint: 'https://otel.highlight.io:4318/v1/traces',
    longSpan: { maxAgeMs: 1800000, sweepIntervalMs: 60000 },
    metrics: { enabled: false, endpoint: 'https://otel.highlight.io:4318/v1/metrics', exportIntervalMs: 60000 },
  },
};

const booted: IContainer[] = [];

function configurationOf(values: Record<string, unknown>): Class<FrameworkConfiguration> {
  const json = JSON.stringify(values);
  return class OtelChildConfiguration extends FrameworkConfiguration {
    protected loadSources(): void {
      this.Sources = [];
    }

    protected onLoad(): unknown {
      return JSON.parse(json) as unknown;
    }
  };
}

async function boot(values: Record<string, unknown>): Promise<Configuration> {
  const child = DI.RootContainer.child();
  booted.push(child);
  child.register(configurationOf(values)).as(Configuration);
  registerConfigurationSchema(OTEL_CONFIGURATION_SCHEMA, child);
  registerConfigurationSchema(METRICS_CONFIGURATION_SCHEMA, child);
  return child.resolve(Configuration);
}

async function violationPaths(values: Record<string, unknown>): Promise<string[]> {
  try {
    await boot(values);
  } catch (e) {
    if (!(e instanceof InvalidConfiguration)) throw e;
    return e.violations.map((v) => v.path);
  }
  throw new Error('expected InvalidConfiguration, the boot succeeded');
}

describe('otel configuration', () => {
  afterEach(async () => {
    for (const c of booted.splice(0).reverse()) await c.dispose();
  });

  it('has defaults for an app that sets nothing', async () => {
    const config = await boot({});
    expect(config.get('otel')).to.deep.eq(DEFAULTS.otel);
  });

  it('accepts the defaults unchanged', async () => {
    const config = await boot(structuredClone(DEFAULTS));
    expect(config.get('otel')).to.deep.eq(DEFAULTS.otel);
  });

  it('refuses an endpoint that is not http: or https:, which the exporter would send as HTTPS', async () => {
    for (const endpoint of ['ftp://127.0.0.1:9/v1/traces', 'ws://127.0.0.1:9/v1/traces', 'not a url']) {
      expect(await violationPaths({ otel: { endpoint } }), endpoint).to.include('otel.endpoint');
      expect(await violationPaths({ otel: { metrics: { endpoint } } }), endpoint).to.include('otel.metrics.endpoint');
    }
  });

  it('takes a long-span age from 0 ms and a sweep interval from 1 ms, whole milliseconds only', async () => {
    const config = await boot({ otel: { longSpan: { maxAgeMs: 0, sweepIntervalMs: 1 } } });
    expect(config.get('otel.longSpan')).to.deep.eq({ maxAgeMs: 0, sweepIntervalMs: 1 });
    for (const bad of [-1, 1.5]) expect(await violationPaths({ otel: { longSpan: { maxAgeMs: bad } } }), String(bad)).to.include('otel.longSpan.maxAgeMs');
    for (const bad of [0, 1.5]) expect(await violationPaths({ otel: { longSpan: { sweepIntervalMs: bad } } }), String(bad)).to.include('otel.longSpan.sweepIntervalMs');
  });
});
