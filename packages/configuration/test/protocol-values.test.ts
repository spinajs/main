import 'mocha';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { DI, IContainer } from '@spinajs/di';
import { InternalLogger } from '@spinajs/internal-logger';
import { Configuration, ConfigurationSource, ConfigVarProtocol } from '@spinajs/configuration-common';

import { InvalidConfiguration } from '../src/exception.js';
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

class StoreProtocol extends ConfigVarProtocol {
  public static Values = new Map<string, string>();

  public get Protocol() {
    return 'store://';
  }

  public getVar(path: string): Promise<string> {
    const value = StoreProtocol.Values.get(path);
    return value === undefined ? Promise.reject(new Error('the store is not available')) : Promise.resolve(value);
  }
}

const refusalOf = async (loading: Promise<unknown>): Promise<InvalidConfiguration> => {
  try {
    await loading;
  } catch (e) {
    if (e instanceof InvalidConfiguration) return e;
    throw e;
  }
  throw new Error('the configuration was not refused');
};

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

  describe('that cannot be loaded', () => {
    beforeEach(() => {
      StoreProtocol.Values = new Map([['a', 'one']]);
      c.register(StoreProtocol).as(ConfigVarProtocol);
    });

    it('refuse the boot and name every key with its protocol, but not the reference', async () => {
      const refusal = await refusalOf(load({ app1: { a: 'store://a', b: 'store://b-ref', list: [{ d: 'store://d-ref' }, 'tree://c'] } }));

      expect(refusal.violations.map(({ path, schema }) => ({ path, schema }))).to.eql([
        { path: 'app1.b', schema: 'store://' },
        { path: 'app1.list.0.d', schema: 'store://' },
      ]);
      expect(refusal.message).to.include('app1.b').and.include('app1.list.0.d').and.include('store://');
      expect(refusal.message).to.not.include('b-ref').and.not.include('d-ref');
      expect(asked, 'the walk goes on after the first failure').to.include('c');
    });

    it('are logged with the error and the reference up to its options', async () => {
      const error = sinon.stub(InternalLogger, 'error');
      try {
        await refusalOf(load({ app1: { a: 'store://prod/mail?stage=now&optional=false' } }));

        expect(error.calledOnce).to.equal(true);
        const entry = error.args[0][0] as unknown as { error: Error };
        expect(entry).to.include({ key: 'app1.a', protocol: 'store://', value: 'store://prod/mail' });
        expect(entry.error.message).to.equal('the store is not available');
      } finally {
        error.restore();
      }
    });

    it('refuse a reload, which keeps the values it had', async () => {
      const config = await load({ app1: { a: 'store://a' } });
      StoreProtocol.Values.clear();

      const refusal = await refusalOf(config.load());

      expect(refusal.message).to.include('app1.a');
      expect(config.get('app1.a')).to.equal('one');

      StoreProtocol.Values.set('a', 'two');
      await config.load();
      expect(config.get('app1.a')).to.equal('two');
    });
  });
});
