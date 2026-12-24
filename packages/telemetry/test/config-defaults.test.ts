import 'mocha';
import { expect } from 'chai';

import fragment from '../src/config/telemetry.js';
import { TELEMETRY_CONFIGURATION_SCHEMA } from '../src/index.js';
import { bootChild, disposeChildren, violationPaths } from './support/child-config.js';

describe('telemetry configuration defaults', () => {
  afterEach(disposeChildren);

  it('gives an unconfigured app the telemetry values of the shipped config file', async () => {
    const { config } = await bootChild({}, TELEMETRY_CONFIGURATION_SCHEMA);

    expect(config.get('telemetry')).to.deep.equal(fragment.telemetry);
  });

  it('passes the shipped config file unchanged', async () => {
    const { config } = await bootChild({ telemetry: structuredClone(fragment.telemetry) }, TELEMETRY_CONFIGURATION_SCHEMA);

    expect(config.get('telemetry')).to.deep.equal(fragment.telemetry);
  });

  it('leaves health.version unset unless the app sets it', async () => {
    const { config } = await bootChild({ telemetry: { health: { version: '1.2.3' } } }, TELEMETRY_CONFIGURATION_SCHEMA);

    expect(config.get('telemetry.health')).to.deep.equal({ ...fragment.telemetry.health, version: '1.2.3' });
  });

  it('keeps the enabled flag of an endpoint the package does not ship', async () => {
    const { config } = await bootChild({ telemetry: { endpoints: { custom: { enabled: false } } } }, TELEMETRY_CONFIGURATION_SCHEMA);

    expect(config.get('telemetry.endpoints.custom')).to.deep.equal({ enabled: false });
    expect(config.get('telemetry.endpoints.metrics')).to.deep.equal({ enabled: true });
  });

  describe('a bad value fails the boot with the full path of the bad key', () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['a prefix that is no Prometheus name', { prefix: 'my-app' }, 'telemetry.prefix'],
      ['a bucket that is not a number', { buckets: [5, 'ten'] }, 'telemetry.buckets.1'],
      ['a timeline length of 0', { timeline: { length: 0 } }, 'telemetry.timeline.length'],
      ['a fractional route cap', { routes: { maxEntries: 1.5 } }, 'telemetry.routes.maxEntries'],
      ['a perf name cap of 0', { perf: { maxNames: 0 } }, 'telemetry.perf.maxNames'],
      ['an http switch that is not a boolean', { http: { enabled: {} } }, 'telemetry.http.enabled'],
      ['an endpoint switch that is not a boolean', { endpoints: { metrics: { enabled: {} } } }, 'telemetry.endpoints.metrics.enabled'],
      ['a health timeout that is not a number', { health: { timeoutMs: {} } }, 'telemetry.health.timeoutMs'],
    ];

    for (const [label, value, path] of cases) {
      it(`for ${label}`, async () => {
        expect(await violationPaths({ telemetry: value }, TELEMETRY_CONFIGURATION_SCHEMA)).to.include(path);
      });
    }
  });
});

describe('telemetry shipped paths', () => {
  it('scans the controllers of the installed package', () => {
    const normalized = (path: string) => path.replace(/\\/g, '/');

    expect(fragment.system.dirs.controllers.map(normalized)).to.have.length(1);
    expect(normalized(fragment.system.dirs.controllers[0])).to.match(/\/node_modules\/@spinajs\/telemetry\/lib\/controllers$/);
  });
});
