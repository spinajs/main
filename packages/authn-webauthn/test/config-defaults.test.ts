import 'mocha';
import { expect } from 'chai';

import shipped from '../src/config/authn-webauthn.js';
import { AUTHN_WEBAUTHN_CONFIGURATION_SCHEMA } from '../src/schema.js';

const props = AUTHN_WEBAUTHN_CONFIGURATION_SCHEMA.properties;

describe('authn-webauthn shipped config', () => {
  it('holds the schema defaults', () => {
    expect(shipped.authn.webauthn).to.deep.eq({
      rpId: props.rpId.default,
      rpName: props.rpName.default,
      origins: props.origins.default,
      userVerification: props.userVerification.default,
      challengeTtlSeconds: props.challengeTtlSeconds.default,
      recoveryCodes: props.recoveryCodes.default,
      challenges: { maxRows: props.challenges.properties.maxRows.default },
    });
  });

  it('takes a challenge lifetime of 1 to 3600 seconds', () => {
    expect(props.challengeTtlSeconds).to.include({ type: 'integer', minimum: 1, maximum: 3600 });
  });
});
