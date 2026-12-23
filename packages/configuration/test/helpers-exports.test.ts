import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource } from '@spinajs/configuration-common';

import { bindConfigurationContainer, Config, merge, mergeArrays } from '../src/index.js';
import { configurationOf, NoSource } from './fixtures.js';

describe('merge exports', () => {
  it('mergeArrays concatenates arrays for lodash mergeWith', () => {
    expect(mergeArrays([1], [2])).to.deep.equal([1, 2]);
    expect(mergeArrays(undefined as unknown as unknown[], [2])).to.equal(undefined);
  });

  it('merge unions arrays and merges objects in place', () => {
    const to = { a: [1, 2], b: { c: 1 } };
    expect(merge(to, { a: [2, 3], b: { d: 2 } })).to.deep.equal({ a: [1, 2, 3], b: { c: 1, d: 2 } });
  });
});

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
