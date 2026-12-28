import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, ConfigVarProtocol } from '@spinajs/configuration-common';

import { configurationOf, NoSource } from './fixtures.js';

let asked: string[] = [];

class TreeProtocol extends ConfigVarProtocol {
  public get Protocol() {
    return 'tree://';
  }

  public getVar(path: string): Promise<object> {
    asked.push(path);
    return Promise.resolve({ answered: path, more: 'tree://from-the-answer' });
  }
}

describe('protocol values of a configuration', () => {
  let c: IContainer;

  const load = async (values: Record<string, unknown>) => {
    c.register(configurationOf(values)).as(Configuration);
    return c.resolve(Configuration);
  };

  beforeEach(() => {
    asked = [];
    c = DI.RootContainer.child();
    c.register(NoSource).as(ConfigurationSource);
    c.register(TreeProtocol).as(ConfigVarProtocol);
  });
  afterEach(async () => c.dispose());

  it('asks for the strings of an object before those of its nested objects and arrays', async () => {
    const config = await load({ app1: { nested: { b: 'tree://b' }, list: ['tree://c', { d: 'tree://d' }], a: 'tree://a', none: null } });

    expect(asked[0]).to.equal('a');
    expect(asked).to.have.members(['a', 'b', 'c', 'd']);
    expect(config.get('app1.nested.b.answered')).to.equal('b');
    expect(config.get('app1.list[1].d.answered')).to.equal('d');
  });

  it('does not search the answer of a protocol for more protocols', async () => {
    const config = await load({ app1: { a: 'tree://a' } });

    expect(asked).to.eql(['a']);
    expect(config.get('app1.a.more')).to.equal('tree://from-the-answer');
  });

  it('keeps web addresses, whatever their case, and strings without a protocol', async () => {
    const app1 = { web: 'https://example.com/tree://x', upper: 'HTTPS://example.com', mail: 'mailto:a@b.test', plain: 'tree:/x', unknown: 'other://x' };

    expect((await load({ app1 })).get('app1')).to.eql(app1);
    expect(asked).to.eql([]);
  });
});
