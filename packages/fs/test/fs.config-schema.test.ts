import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, FrameworkConfiguration, IConfigLike, InvalidConfiguration } from '@spinajs/configuration';
import { FS_CONFIGURATION_SCHEMA } from '../src/schemas/fs.configuration.js';
import shipped from '../src/config/fs.js';

class NoSource extends ConfigurationSource {
  public get Order() {
    return 0;
  }

  public Load(): Promise<IConfigLike> {
    return Promise.resolve({} as IConfigLike);
  }
}

describe('fs configuration schema', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  function boot(fs: unknown): Promise<Configuration> {
    const child = DI.child();
    children.push(child);
    child.register(FS_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
    child.register(NoSource).as(ConfigurationSource);
    child
      .register(
        class extends FrameworkConfiguration {
          protected loadSources(): void {
            this.Sources = [];
          }

          protected onLoad(): unknown {
            return { fs };
          }
        },
      )
      .as(Configuration);
    return child.resolve(Configuration);
  }

  async function violationsOf(fs: unknown): Promise<string[]> {
    try {
      await boot(fs);
      return [];
    } catch (e) {
      if (e instanceof InvalidConfiguration) return e.violations.map((v) => v.path);
      throw e;
    }
  }

  it('accepts providers with their own options and sections of other packages', async () => {
    expect(
      await violationsOf({
        defaultProvider: 'documents',
        providers: [
          { service: 'fsNative', name: 'documents', basePath: './data' },
          { service: 'fsTemp', name: 'tmp', provider: 'documents', cleanup: true },
        ],
        hasher: { defaultAlgorithm: 'sha512' },
        fileInfo: { timeout: 5000, args: ['-n', '-G'] },
        middlewareTimeoutMs: 1000,
        onedrive: { clientId: 'x' },
      }),
    ).to.deep.equal([]);
  });

  it('refuses a provider without a service and a wrong typed timeout', async () => {
    expect(await violationsOf({ defaultProvider: 'documents', providers: [{ name: 'documents' }] })).to.deep.equal(['fs.providers.0.service']);
    expect(await violationsOf({ providers: [], fileInfo: { timeout: 'soon' } })).to.deep.equal(['fs.fileInfo.timeout']);
    expect(await violationsOf({ providers: 'documents' })).to.deep.equal(['fs.providers']);
  });

  it('defaults the timeouts, the hash algorithm and the exiftool arguments', async () => {
    const configuration = await boot({ providers: [] });

    expect(configuration.get('fs.middlewareTimeoutMs')).to.equal(30000);
    expect(configuration.get('fs.hasher.defaultAlgorithm')).to.equal('sha256');
    expect(configuration.get('fs.fileInfo.timeout')).to.equal(30000);
    expect(configuration.get('fs.fileInfo.args')).to.deep.equal(['-n']);
  });

  it('keeps values that are set', async () => {
    const configuration = await boot({ providers: [], middlewareTimeoutMs: 10, hasher: { defaultAlgorithm: 'md5' }, fileInfo: { timeout: 5, args: ['-G'] } });

    expect(configuration.get('fs.middlewareTimeoutMs')).to.equal(10);
    expect(configuration.get('fs.hasher.defaultAlgorithm')).to.equal('md5');
    expect(configuration.get('fs.fileInfo.timeout')).to.equal(5);
    expect(configuration.get('fs.fileInfo.args')).to.deep.equal(['-G']);
  });

  it('refuses a middleware timeout that is not above 0', async () => {
    expect(await violationsOf({ providers: [], middlewareTimeoutMs: 0 })).to.deep.equal(['fs.middlewareTimeoutMs']);
  });

  it('ships the schema defaults in the package config, fileInfo.args aside', async () => {
    const configuration = await boot({ providers: [] });

    expect(shipped.fs).to.deep.equal({
      middlewareTimeoutMs: configuration.get('fs.middlewareTimeoutMs'),
      hasher: configuration.get('fs.hasher'),
      fileInfo: { timeout: configuration.get('fs.fileInfo.timeout') },
    });
  });
});
