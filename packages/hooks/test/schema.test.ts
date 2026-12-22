import * as chai from 'chai';
import 'mocha';
import { expectTypeOf } from 'expect-type';
import type { Configuration } from '@spinajs/configuration-common';
import { DI } from '@spinajs/di';

import shipped from '../src/config/hooks.js';
import { HOOKS_CONFIGURATION_SCHEMA, HooksConfigBootstrapper } from '../src/index.js';
import { boot, disposeChildren, rejectionOf } from './support.js';

const expect = chai.expect;

// Compile-time checks only: the function is never called.
function typedPathChecks(config: Configuration): void {
  expectTypeOf(config.get('hooks.timeoutMs')).toEqualTypeOf<number>();
  expectTypeOf(config.get('hooks.maxDepth')).toEqualTypeOf<number>();
}

describe('hooks configuration schema', function () {
  this.timeout(10000);

  afterEach(disposeChildren);

  it('fills the defaults', async () => {
    const { child } = await boot({});
    const { Configuration } = await import('@spinajs/configuration');
    const configuration = await child.resolve(Configuration);

    expect(configuration.get('hooks.timeoutMs')).to.eq(5000);
    expect(configuration.get('hooks.maxDepth')).to.eq(8);
  });

  for (const [key, value] of [
    ['timeoutMs', 0],
    ['timeoutMs', 60001],
    ['maxDepth', 0],
    ['maxDepth', 33],
  ] as const) {
    it(`rejects hooks.${key} = ${value}`, async () => {
      const e = await rejectionOf(boot({ hooks: { [key]: value } }));

      expect(String((e as Error).message)).to.contain(key);
    });
  }

  it('ships the schema defaults in the package config', async () => {
    const { child } = await boot({});
    const { Configuration } = await import('@spinajs/configuration');
    const configuration = await child.resolve(Configuration);

    expect(shipped.hooks).to.deep.eq({ timeoutMs: configuration.get('hooks.timeoutMs'), maxDepth: configuration.get('hooks.maxDepth') });
  });

  it('registers the schema again from its Bootstrapper, after DI.clearCache() dropped the import-time one', () => {
    const schemas = (): object[] => DI.get(Array.ofType<object>('__configurationSchema__')) ?? [];
    const saved = [...schemas()];
    try {
      DI.uncache('__configurationSchema__');
      new HooksConfigBootstrapper().bootstrap();
      expect(schemas()).to.include(HOOKS_CONFIGURATION_SCHEMA);
    } finally {
      DI.uncache('__configurationSchema__');
      for (const other of saved) DI.register(other).asValue('__configurationSchema__');
    }
  });

  it('config paths are typed through the generated declaration', () => {
    expect(typedPathChecks).to.be.a('function');
  });

  it('accepts a __file__ marker on the root object, as a tree built by hand may carry', async () => {
    await boot({ hooks: { timeoutMs: 100, __file__: ['config/hooks.js'] } });
  });

  it('accepts the bounds', async () => {
    await boot({ hooks: { timeoutMs: 60000, maxDepth: 32 } });
    await boot({ hooks: { timeoutMs: 1, maxDepth: 1 } });
  });

  it('rejects an unknown key under hooks', async () => {
    const e = await rejectionOf(boot({ hooks: { maxDepth: 4, timeout: 5 } }));

    expect(String((e as Error).message)).to.contain('timeout');
  });
});
