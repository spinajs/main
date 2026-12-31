import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, ConfigVar, ConfigVarProtocol, IConfigLike } from '@spinajs/configuration-common';

import { NoSource } from './fixtures.js';
import { FrameworkConfiguration } from '../src/configuration.js';
import { InvalidConfiguration } from '../src/exception.js';
import { ConfigLayers } from '../src/sources.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const MAIL = {
  $id: 'test-origin-mail',
  $configurationModule: 'mail',
  type: 'object',
  properties: {
    port: { type: 'integer', maximum: 1000, default: 25 },
    tls: { type: 'boolean', default: true },
    pool: { type: 'object', default: {}, properties: { size: { type: 'integer', default: 5 } } },
  },
};

class FileLikeSource extends ConfigurationSource {
  public Layers: () => ConfigLayers = () => ({
    packages: { mail: { from: 'package', sender: 'package' }, queue: { connections: ['package'] }, fs: { providers: ['package'] } },
    app: { mail: { from: 'file', host: 'file', hosts: ['a', 'b'] }, queue: { connections: ['file'] } },
  });

  public get Order() {
    return 1;
  }

  public LoadLayers(): Promise<ConfigLayers> {
    return Promise.resolve(this.Layers());
  }

  public Load(): Promise<IConfigLike> {
    return Promise.reject(new Error('the boot loads the layers'));
  }
}

class AccountProtocol extends ConfigVarProtocol {
  public get Protocol() {
    return 'account://';
  }

  public getVar(path: string): Promise<object> {
    return Promise.resolve({ user: path, keys: { main: 'm' } });
  }
}

class PanelSource extends ConfigurationSource {
  public Values: IConfigLike = {};

  public get Order() {
    return 999;
  }

  public Load(): Promise<IConfigLike> {
    return Promise.resolve(this.Values);
  }
}

describe('originOf', () => {
  const booted: IContainer[] = [];

  async function boot(panelValues: IConfigLike = {}, onLoad: unknown = null) {
    const files = new FileLikeSource();
    const panel = new PanelSource();
    panel.Values = panelValues;
    const container = DI.child();
    booted.push(container);
    container.register(MAIL).asValue('__configurationSchema__');
    container.register(NoSource).as(ConfigurationSource);
    container.register(AccountProtocol).as(ConfigVarProtocol);
    container
      .register(
        class extends FrameworkConfiguration {
          protected loadSources(): void {
            this.Sources = [files, panel];
          }

          protected onLoad(): unknown {
            return onLoad;
          }
        },
      )
      .as(Configuration);
    return { config: await container.resolve(Configuration), files, panel };
  }

  afterEach(async () => {
    for (const c of booted.splice(0).reverse()) await c.dispose();
  });

  it('names the layer of a value: package or schema default, file, the class of another source', async () => {
    const { config } = await boot({ mail: { bcc: 'panel' } });

    expect(config.originOf('mail.sender')).to.equal('default');
    expect(config.originOf('mail.port')).to.equal('default');
    expect(config.originOf('mail.pool.size')).to.equal('default');
    expect(config.originOf('app.name')).to.equal('default');
    expect(config.originOf(['mail', 'host'])).to.equal('file');
    expect(config.originOf('mail.bcc')).to.equal('PanelSource');
    expect(config.originOf('mail.nothing')).to.equal(undefined);
    expect(config.originOf('mail.nothing.below')).to.equal(undefined);
  });

  it('answers a path below a scalar or null for that value', async () => {
    const { config, files } = await boot();
    files.Layers = () => ({ packages: { mail: { sender: 'package' } }, app: { mail: { host: 'file', relay: null } } });
    await config.load();

    expect(config.originOf('mail.host.below')).to.equal('file');
    expect(config.originOf('mail.relay.below')).to.equal('file');
    expect(config.originOf('mail.sender.below')).to.equal('default');
  });

  it('gives what a protocol answered the layer of its reference', async () => {
    const { config, files } = await boot({ panel: { account: 'account://p' } });
    files.Layers = () => ({ packages: { queue: { account: 'account://q' } }, app: { mail: { account: 'account://f' } } });
    await config.load();

    expect(config.get('mail.account.keys.main')).to.equal('m');
    for (const path of ['mail.account', 'mail.account.user', 'mail.account.keys.main']) expect(config.originOf(path), path).to.equal('file');
    expect(config.originOf('mail.account.nothing')).to.equal(undefined);
    expect(config.originOf('panel.account.user')).to.equal('PanelSource');
    expect(config.originOf('queue.account.user')).to.equal('default');
  });

  it('answers the last layer that set a value, also when the layers agree', async () => {
    const { config } = await boot({ mail: { host: 'file' } });

    expect(config.originOf('mail.from')).to.equal('file');
    expect(config.originOf('mail.host')).to.equal('PanelSource');
  });

  it('answers runtime for onLoad(), set() and merge(), and leaves the keys beside it', async () => {
    const { config } = await boot({}, { mail: { loaded: 1 } });
    config.set('mail.port', 30);
    config.merge('mail', { from: 'merged' });

    for (const path of ['mail.loaded', 'mail.port', 'mail.from']) expect(config.originOf(path), path).to.equal('runtime');
    expect(config.originOf('mail.host')).to.equal('file');
    expect(config.originOf('mail')).to.equal('runtime');
  });

  it('a set() below a section or into an array does not change where the section or the array comes from', async () => {
    const { config } = await boot();
    config.set('mail.from', 'code');
    config.set('mail.hosts[0]', 'code');
    config.set('fs.other', 'code');
    config.set('fs.providers[0]', 'code');

    expect(config.originOf('mail')).to.equal('file');
    expect(config.originOf('mail.hosts')).to.equal('file');
    expect(config.originOf('fs')).to.equal('default');
    expect(config.originOf('fs.other')).to.equal('runtime');
    expect(config.originOf('fs.providers')).to.equal('default');
  });

  it('a set() of a section drops what the file set in it, and its schema defaults are defaults', async () => {
    const { config } = await boot({ mail: { port: 26 } });
    config.set('mail', { host: 'code' });

    expect(config.originOf('mail.host')).to.equal('runtime');
    expect(config.originOf('mail.from')).to.equal(undefined);
    expect(config.get('mail.port')).to.equal(25);
    expect(config.originOf('mail.port')).to.equal('default');
  });

  it('answers an array as one value, by the last layer that added to it', async () => {
    const { config } = await boot();

    expect(config.get('queue.connections')).to.deep.equal(['package', 'file']);
    expect(config.originOf('queue.connections')).to.equal('file');
    expect(config.originOf('queue.connections[0]')).to.equal('file');
    expect(config.originOf('fs.providers')).to.equal('default');
  });

  it('loads no lazy value', async () => {
    let loads = 0;
    class CountedVar extends ConfigVar {
      public get(): unknown {
        loads++;
        return super.get();
      }
    }
    const { config } = await boot({ mail: { secret: new CountedVar(() => ({ user: 'u' })) } });
    const before = loads;

    expect(config.originOf('mail.secret')).to.equal('PanelSource');
    expect(config.originOf('mail.secret.user')).to.equal('PanelSource');
    config.set('copy', config.get('mail'));
    expect(config.originOf('copy.secret')).to.equal('runtime');
    expect(loads).to.equal(before);
  });

  it('takes a value that holds itself', async () => {
    const { config } = await boot();
    const client: Record<string, unknown> = { name: 'c' };
    client.self = client;
    config.set('client', client);

    expect(config.originOf('client.name')).to.equal('runtime');
  });

  it('keeps the origins when set() or load() is refused, and rebuilds them when load() passes', async () => {
    const { config, files } = await boot();
    config.set('mail.from', 'code');
    expect(() => config.set('mail.port', 5000)).to.throw(InvalidConfiguration);
    expect(config.originOf('mail.port')).to.equal('default');

    files.Layers = () => ({ packages: {}, app: { mail: { port: 5000 } } });
    await expect(config.load()).to.be.rejectedWith(InvalidConfiguration);
    expect(config.originOf('mail.port')).to.equal('default');
    expect(config.originOf('mail.from')).to.equal('runtime');

    files.Layers = () => ({ packages: {}, app: { mail: { port: 500, from: 'file' } } });
    await config.load();
    expect(config.originOf('mail.port')).to.equal('file');
    expect(config.originOf('mail.from')).to.equal('file');
  });

  it('names a source merged after boot', async () => {
    const { config } = await boot();
    config.set('mail.from', 'code');
    await config.mergeSource(
      class LateSource extends PanelSource {
        public Values: IConfigLike = { mail: { from: 'late' } };
      },
    );

    expect(config.originOf('mail.from')).to.equal('LateSource');
  });
});
