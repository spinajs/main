import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import { configurationViolations, createTestApp } from '@spinajs/testing';

import '../src/schema.js';

const violations = (webauthn: Record<string, unknown>) => configurationViolations({ config: { authn: { webauthn } } });

describe('authn-webauthn configuration', function () {
  this.timeout(30000);

  it('has a value for every key an application leaves out', async () => {
    const app = await createTestApp({ scope: 'child', bootstrap: false, config: { authn: {} } });
    try {
      expect(app.config.get('authn.webauthn')).to.deep.eq({
        rpId: 'localhost',
        rpName: 'SpinaJS',
        origins: [],
        userVerification: 'preferred',
        challengeTtlSeconds: 300,
        recoveryCodes: 10,
        challenges: { maxRows: 100000 },
      });
    } finally {
      await app.dispose();
    }
  });

  it('refuses an unknown key of challenges instead of ignoring it', async () => {
    expect(await violations({ challenges: { maxRow: 5 } })).to.include('authn.webauthn.challenges.maxRow');
  });

  it('takes a challenge lifetime of 1 to 3600 seconds', async () => {
    for (const seconds of [1, 3600]) expect(await violations({ challengeTtlSeconds: seconds }), String(seconds)).to.deep.eq([]);
    for (const seconds of [0, 1.5, 3601]) expect(await violations({ challengeTtlSeconds: seconds }), String(seconds)).to.include('authn.webauthn.challengeTtlSeconds');
  });
});
