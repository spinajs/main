import { expect } from 'chai';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import shipped from '../src/config/email-verification.js';
import { DEFAULT_LIST_SOURCE } from '../src/schema.js';
import '../src/register-schema.js';

class NoSourcesConfiguration extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return {};
  }
}

describe('emailVerification shipped config', () => {
  after(() => {
    DI.unregister(NoSourcesConfiguration);
    DI.uncache(Configuration);
  });

  it('equals the schema defaults, the lists with entries aside', async () => {
    DI.uncache(Configuration);
    DI.register(NoSourcesConfiguration).as(Configuration);
    const cfg = await DI.resolve(Configuration);
    const lists = { ...shipped.emailVerification.lists, sources: [{ ...DEFAULT_LIST_SOURCE }] };
    expect(cfg.get('emailVerification')).to.deep.eq({
      ...shipped.emailVerification,
      verifiers: [{ service: 'ListVerifier' }, { service: 'DnsVerifier' }],
      lists,
    });
  });
});
