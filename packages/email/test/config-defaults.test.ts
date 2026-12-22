import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration, InvalidConfiguration } from '@spinajs/configuration';

import shipped from '../src/config/email.js';
import '../src/index.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

let values: Record<string, unknown> = {};

class DefaultsConf extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return { email: values };
  }
}

async function boot(email: Record<string, unknown>): Promise<Configuration> {
  values = email;
  DI.clearCache();
  DI.register(DefaultsConf).as(Configuration);
  return DI.resolve(Configuration);
}

describe('email shipped config', function () {
  this.timeout(15000);

  after(() => {
    DI.unregister(DefaultsConf);
    DI.clearCache();
  });

  it('equals the schema defaults, connections aside', async () => {
    const cfg = await boot({});
    // Config arrays concatenate, so the file ships no connections list.
    expect(cfg.get('email')).to.deep.eq({ ...shipped.email, connections: [] });
  });

  it('fills the resilience defaults of a connection', async () => {
    const cfg = await boot({ connections: [{ name: 'main', service: 'BlackHoleEmailTransport' }] });
    expect(cfg.get<{ resilience: unknown }[]>('email.connections')[0].resilience).to.deep.eq({ retries: 2, delay: 500, timeout: 30_000 });
  });

  it('keeps a password purpose default the app did not override', async () => {
    const cfg = await boot({ password: { reset: { subject: 'Zmień hasło' } } });
    expect(cfg.get('email.password.reset')).to.deep.eq({ subject: 'Zmień hasło', template: { file: 'authn/reset.mjml', fs: 'email-builtin-templates' } });
  });

  for (const [what, email] of [
    ['a negative retry count', { retry: { count: -1 } }],
    ['a fractional retry count', { retry: { count: 1.5 } }],
    ['port 0', { connections: [{ name: 'main', service: 'BlackHoleEmailTransport', port: 0 }] }],
    ['port 65536', { connections: [{ name: 'main', service: 'BlackHoleEmailTransport', port: 65536 }] }],
    ['a negative resilience retries', { connections: [{ name: 'main', service: 'BlackHoleEmailTransport', resilience: { retries: -1 } }] }],
    ['a zero resilience timeout', { connections: [{ name: 'main', service: 'BlackHoleEmailTransport', resilience: { timeout: 0 } }] }],
  ] as const) {
    it(`fails the boot on ${what}`, async () => {
      await expect(boot(email)).to.be.rejectedWith(InvalidConfiguration);
    });
  }
});
