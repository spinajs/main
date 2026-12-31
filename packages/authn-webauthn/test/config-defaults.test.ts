import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { DI } from '@spinajs/di';

import '../src/register-schema.js';
import { AUTHN_WEBAUTHN_CONFIGURATION_SCHEMA } from '../src/schema.js';

const props = AUTHN_WEBAUTHN_CONFIGURATION_SCHEMA.properties;

class MistypedConfiguration extends FrameworkConfiguration {
  protected onLoad(): IConfigLike {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      authn: { webauthn: { challenges: { maxRow: 5 } } },
    };
  }
}

describe('authn-webauthn configuration defaults', () => {
  it('come from the schema', () => {
    const { challenges, ...rest } = props;
    expect(Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, value.default]))).to.deep.eq({
      rpId: 'localhost',
      rpName: 'SpinaJS',
      origins: [],
      userVerification: 'preferred',
      challengeTtlSeconds: 300,
      recoveryCodes: 10,
    });
    expect(challenges.properties.maxRows.default).to.eq(100000);
  });

  it('refuses an unknown key of challenges instead of dropping it', async () => {
    const container = DI.child();
    container.register(MistypedConfiguration).as(Configuration);
    let error: unknown;
    try {
      await container.resolve(Configuration);
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(Error).with.property('message').that.includes('authn.webauthn.challenges.maxRow');
  }).timeout(30000);

  it('takes a challenge lifetime of 1 to 3600 seconds', () => {
    expect(props.challengeTtlSeconds).to.include({ type: 'integer', minimum: 1, maximum: 3600 });
  });
});
