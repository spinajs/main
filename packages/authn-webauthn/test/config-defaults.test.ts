import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import { configurationViolations } from '@spinajs/testing';

import { AUTHN_WEBAUTHN_CONFIGURATION_SCHEMA } from '../src/schema.js';

const props = AUTHN_WEBAUTHN_CONFIGURATION_SCHEMA.properties;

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

  it('refuses an unknown key of challenges instead of ignoring it', async () => {
    const violations = await configurationViolations({ schemas: [AUTHN_WEBAUTHN_CONFIGURATION_SCHEMA], config: { authn: { webauthn: { challenges: { maxRow: 5 } } } } });
    expect(violations).to.include('authn.webauthn.challenges.maxRow');
  }).timeout(30000);

  it('takes a challenge lifetime of 1 to 3600 seconds', () => {
    expect(props.challengeTtlSeconds).to.include({ type: 'integer', minimum: 1, maximum: 3600 });
  });
});
