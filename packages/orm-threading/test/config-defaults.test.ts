import { Configuration, FrameworkConfiguration, InvalidConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import '@spinajs/log';
import { expect } from 'chai';
import shipped from '../src/config/orm-threading.js';
import { OrmThreadingConfigBootstrapper, THREADING_MUTEX_CONFIGURATION_SCHEMA } from '../src/index.js';

class SchemaConf extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }
}

describe('threading.mutex configuration', () => {
  let child: IContainer;

  beforeEach(() => {
    child = DI.RootContainer.child();
    child.register(THREADING_MUTEX_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
    child.register(SchemaConf).as(Configuration);
  });

  it('registers the schema again from its Bootstrapper after DI.clearCache()', () => {
    DI.clearCache();
    new OrmThreadingConfigBootstrapper().bootstrap();
    expect(DI.get(Array.ofType('__configurationSchema__'))).to.include(THREADING_MUTEX_CONFIGURATION_SCHEMA);
  });

  it('fills the values the package config ships from the schema', async () => {
    const config = await child.resolve(Configuration);
    expect(config.get('threading.mutex')).to.deep.equal(shipped.threading.mutex);
  });

  it('refuses a check interval of 0 ms, a negative ttl and a holder that is not a string of at most 32 characters', async () => {
    const config = await child.resolve(Configuration);
    expect(() => config.set('threading.mutex.checkInterval', 0)).to.throw(InvalidConfiguration, 'threading.mutex.checkInterval');
    expect(() => config.set('threading.mutex.ttl', -1)).to.throw(InvalidConfiguration, 'threading.mutex.ttl');
    expect(() => config.set('threading.mutex.holder', {})).to.throw(InvalidConfiguration, 'threading.mutex.holder');
    expect(() => config.set('threading.mutex.holder', 'h'.repeat(33))).to.throw(InvalidConfiguration, 'threading.mutex.holder');
    expect(config.get('threading.mutex')).to.deep.equal(shipped.threading.mutex);
  });
});
