import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource } from '@spinajs/configuration-common';
import type { UsageOptions } from '@spinajs/usage';

import { configurationOf, NoSource } from './fixtures.js';
import { InvalidConfiguration } from '../src/exception.js';
import { SYSTEM_CONFIGURATION_SCHEMA } from '../src/schemas/system.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const booted: IContainer[] = [];

async function boot(values: Record<string, unknown>, env?: Record<string, string>) {
  const calls: UsageOptions[] = [];
  class Probe extends configurationOf(values) {
    protected reportUsage(): void {
      calls.push(this.usageOptions());
    }
  }
  const child = DI.child();
  booted.push(child);
  if (env) child.register(env).asValue('process.env');
  child.register(SYSTEM_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
  child.register(NoSource).as(ConfigurationSource);
  child.register(Probe).as(Configuration);
  const config = await child.resolve(Configuration);
  return { calls, config };
}

describe('configuration usage reporting', () => {
  afterEach(async () => {
    for (const c of booted.splice(0).reverse()) await c.dispose();
  });

  it('reports once after a successful resolve, from the working directory', async () => {
    const { calls } = await boot({});
    expect(calls).to.have.length(1);
    expect(calls[0].cwd).to.equal(process.cwd());
    expect(calls[0].enabled).to.equal(true);
  });

  it('defaults system.usage.enabled to true', async () => {
    const { config } = await boot({});
    expect(config.get('system.usage.enabled')).to.equal(true);
  });

  it('passes the config switch', async () => {
    const { calls } = await boot({ system: { usage: { enabled: false } } });
    expect(calls[0].enabled).to.equal(false);
  });

  it('passes the normalized environment and the merged env', async function () {
    // FrameworkConfiguration reads process.env.APP_ENV before the DI value, so a shell that sets it decides.
    if (process.env.APP_ENV !== undefined) this.skip();
    const { calls } = await boot({}, { APP_ENV: 'production', DO_NOT_TRACK: '1' });
    expect(calls[0].environment).to.equal('prod');
    expect(calls[0].env.DO_NOT_TRACK).to.equal('1');
  });

  it('passes NODE_ENV=test as the test environment when APP_ENV is unset', async function () {
    // DI cannot stand in for NODE_ENV here: the fallback reads the real process.env.
    if (process.env.APP_ENV !== undefined) this.skip();
    const saved = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    try {
      const { calls } = await boot({});
      expect(calls[0].environment).to.equal('test');
    } finally {
      if (saved === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = saved;
    }
  });

  it('refuses a non-boolean switch and does not report', async () => {
    const calls: UsageOptions[] = [];
    class Probe extends configurationOf({ system: { usage: { enabled: 'no' } } }) {
      protected reportUsage(): void {
        calls.push(this.usageOptions());
      }
    }
    const child = DI.child();
    booted.push(child);
    child.register(SYSTEM_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
    child.register(NoSource).as(ConfigurationSource);
    child.register(Probe).as(Configuration);
    await expect(child.resolve(Configuration)).to.be.rejectedWith(InvalidConfiguration);
    expect(calls).to.deep.equal([]);
  });
});
