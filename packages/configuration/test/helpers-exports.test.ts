import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource } from '@spinajs/configuration-common';

import { bindConfigurationContainer, Config } from '../src/index.js';
import { configurationOf, NoSource } from './fixtures.js';

describe('bindConfigurationContainer', () => {
  class Reader {
    @Config('reader.value')
    public Value: string;
  }

  let c: IContainer;
  beforeEach(async () => {
    c = DI.RootContainer.child();
    c.register(NoSource).as(ConfigurationSource);
    c.register(configurationOf({ reader: { value: 'child' } })).as(Configuration);
    await c.resolve(Configuration);
  });
  afterEach(async () => c.dispose());

  it('makes @Config of an instance built with new read the bound container', () => {
    const reader = bindConfigurationContainer(new Reader(), c);
    expect(reader.Value).to.equal('child');
    expect(Object.keys(reader)).to.not.include('__configurationContainer__');
  });
});
