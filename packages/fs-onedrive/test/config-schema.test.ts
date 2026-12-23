import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, FrameworkConfiguration, InvalidConfiguration } from '@spinajs/configuration';

import shipped from '../src/config/fs-onedrive.js';
import { FS_ONEDRIVE_CONFIGURATION_SCHEMA } from '../src/schemas/fs-onedrive.configuration.js';

describe('fs.onedrive configuration schema', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  function boot(onedrive: unknown): Promise<Configuration> {
    const child = DI.child();
    children.push(child);
    child.register(FS_ONEDRIVE_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
    child
      .register(
        class extends FrameworkConfiguration {
          protected loadSources(): void {
            this.Sources = [];
          }

          protected onLoad(): unknown {
            return onedrive === undefined ? {} : { fs: { onedrive } };
          }
        },
      )
      .as(Configuration);
    return child.resolve(Configuration);
  }

  it('defaults both endpoints to the public Microsoft cloud', async () => {
    const configuration = await boot(undefined);

    expect(configuration.get('fs.onedrive')).to.deep.equal({ aad_endpoint: 'https://login.microsoftonline.com/', graph_endpoint: 'https://graph.microsoft.com/' });
  });

  it('keeps an endpoint that is set', async () => {
    const configuration = await boot({ graph_endpoint: 'https://graph.microsoft.us/' });

    expect(configuration.get('fs.onedrive.graph_endpoint')).to.equal('https://graph.microsoft.us/');
    expect(configuration.get('fs.onedrive.aad_endpoint')).to.equal('https://login.microsoftonline.com/');
  });

  it('refuses an endpoint that is not a URL', async () => {
    let error: unknown;
    try {
      await boot({ aad_endpoint: 'login.microsoftonline.com' });
    } catch (e) {
      error = e;
    }

    expect(error).to.be.instanceOf(InvalidConfiguration);
    expect((error as InvalidConfiguration).violations.map((v) => v.path)).to.deep.equal(['fs.onedrive.aad_endpoint']);
  });

  it('ships the schema defaults in the package config', async () => {
    const configuration = await boot(undefined);

    expect(shipped.fs.onedrive).to.deep.equal(configuration.get('fs.onedrive'));
  });
});
