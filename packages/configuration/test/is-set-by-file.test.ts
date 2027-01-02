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
  $id: 'test-set-by-file-mail',
  $configurationModule: 'mail',
  type: 'object',
  properties: { port: { type: 'integer', maximum: 1000, default: 25 } },
};

class FilesSource extends ConfigurationSource {
  public App: IConfigLike = { mail: { host: 'file', from: 'file', nested: { a: 1 } } };

  public get Order() {
    return 1;
  }

  public LoadLayers(): Promise<ConfigLayers> {
    return Promise.resolve({ packages: { mail: { sender: 'package', from: 'package' } }, app: this.App });
  }

  public Load(): Promise<IConfigLike> {
    return Promise.reject(new Error('the boot loads the layers'));
  }
}

class PanelSource extends ConfigurationSource {
  public get Order() {
    return 999;
  }

  public Load(): Promise<IConfigLike> {
    return Promise.resolve({ mail: { host: 'panel', bcc: 'panel' } });
  }
}

class AccountProtocol extends ConfigVarProtocol {
  public get Protocol() {
    return 'account://';
  }

  public getVar(path: string): Promise<object> {
    return Promise.resolve({ user: path });
  }
}

describe('isSetByFile', () => {
  const booted: IContainer[] = [];

  async function boot(app?: IConfigLike, onLoad: unknown = null) {
    const files = new FilesSource();
    files.App = app ?? files.App;
    const container = DI.child();
    booted.push(container);
    container.register(MAIL).asValue('__configurationSchema__');
    container.register(NoSource).as(ConfigurationSource);
    container.register(AccountProtocol).as(ConfigVarProtocol);
    container
      .register(
        class extends FrameworkConfiguration {
          protected loadSources(): void {
            const json = new FilesSource();
            json.App = { json: { title: 'file' } };
            this.Sources = [files, json, new PanelSource()];
          }

          protected onLoad(): unknown {
            return onLoad;
          }
        },
      )
      .as(Configuration);
    return { config: await container.resolve(Configuration), files };
  }

  function expectAnswers(config: Configuration, answers: Record<string, boolean>) {
    expect(Object.fromEntries(Object.keys(answers).map((path) => [path, config.isSetByFile(path)]))).to.deep.equal(answers);
  }

  afterEach(async () => {
    for (const c of booted.splice(0).reverse()) await c.dispose();
  });

  it('answers for the config files of the application only, those of every file source', async () => {
    const { config } = await boot();

    expect(config.get('mail')).to.deep.equal({ host: 'panel', from: 'file', nested: { a: 1 }, sender: 'package', bcc: 'panel', port: 25 });
    expectAnswers(config, { 'mail.host': true, 'mail.from': true, 'json.title': true, mail: true, 'mail.sender': false, 'mail.bcc': false, 'mail.port': false, 'mail.nothing.below': false, 'mail.toString': false });
    expect(config.isSetByFile(['mail', 'host'])).to.equal(true);
  });

  it('keeps the answer after onLoad(), set() of the key or of its whole section, and merge()', async () => {
    const { config } = await boot(undefined, { mail: { from: 'code', loaded: 1 } });
    const same = () => expectAnswers(config, { 'mail.from': true, 'mail.host': true, 'mail.nested.a': true, 'mail.nested.b': false, 'mail.loaded': false });
    same();

    config.set('mail.from', 'code');
    config.set('mail.nested.b', 2);
    config.merge('mail', { nested: { b: 3 } });
    same();

    config.set('mail', { sender: 'code', nested: { b: 4 } });
    same();
  });

  it('takes an array, a reference, null and a lazy value as one value, and undefined as not set', async () => {
    let loads = 0;
    const lazy = new ConfigVar(() => ({ user: ++loads }));
    const { config } = await boot({ site: { hosts: ['a'], account: 'account://f', relay: null, secret: lazy, unset: undefined } });

    expect(config.get('site.account.user')).to.equal('f');
    const before = loads;
    expectAnswers(config, {
      'site.hosts': true,
      'site.hosts[0]': true,
      'site.account.user': true,
      'site.account.other': true,
      'site.relay': true,
      'site.relay.host': true,
      'site.secret': true,
      'site.secret.user': true,
      'site.unset': false,
      'site.unset.below': false,
    });
    expect(loads).to.equal(before);
  });

  it('follows load(), and keeps its answers when load() is refused', async () => {
    const { config, files } = await boot();
    files.App = { mail: { port: 5000 } };
    await expect(config.load()).to.be.rejectedWith(InvalidConfiguration);
    expectAnswers(config, { 'mail.port': false, 'mail.host': true });

    files.App = { mail: { port: 500 } };
    await config.load();
    expectAnswers(config, { 'mail.port': true, 'mail.host': false });
  });
});
