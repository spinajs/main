import 'mocha';
import { expect } from 'chai';

import { encodeFlow, flowSecrets, sessionBindingOf } from '../src/flow/cookie.js';
import type { OidcFlow } from '../src/flow/cookie.js';
import { atHashOf } from '../src/token/id-token.js';
import { FakeIdp } from './support/fake-idp.js';
import { providerRequests } from './support/provider-requests.js';
import { disposeTestApps } from '@spinajs/testing';

const FLOW: OidcFlow = Object.freeze({ v: 1, p: 'corp', s: 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE', t: 1790000000, r: '/app', u: 'https://app.example.test/cb', m: 'login' });

describe('authn-oidc hash vectors', () => {
  afterEach(disposeTestApps);

  it('sessionBindingOf keeps its fixed output', () => {
    expect(sessionBindingOf('raw-session')).to.eq('5324142225a608e80372b028cf938c6b1d01aaad4c5978a8958c70b288d6fcf6');
  });

  it('flowSecrets keeps its fixed state, nonce and PKCE pair', () => {
    expect(flowSecrets(FLOW)).to.deep.eq({
      state: 'thJTHbQAt0urD5or9P74zc6EplqO0GcSGYRdHqnHf6Q',
      nonce: 'q3688ryHYMLFcRNjzGfvrKr6j63AbZtej5pB9WR-QyE',
      codeVerifier: 'MuBMFU3uPCm5cz9wAJAwxJvC2HiLtJzqNIicDsc22xs',
      codeChallenge: 'L9_BMvMZBQWNRg_YVclzX7gigyaGlEs-SjfkiGT9fCY',
    });
  });

  it('encodeFlow keeps its fixed cookie value', () => {
    expect(encodeFlow(FLOW)).to.eq('eyJ2IjoxLCJwIjoiY29ycCIsInMiOiJBYkNkRWZHaElqS2xNbk9wUXJTdFV2V3hZejAxMjM0NTY3ODktX0FiQ2RFIiwidCI6MTc5MDAwMDAwMCwiciI6Ii9hcHAiLCJ1IjoiaHR0cHM6Ly9hcHAuZXhhbXBsZS50ZXN0L2NiIiwibSI6ImxvZ2luIn0');
  });

  it('atHashOf gives the at_hash of OpenID Connect Core A.3, and for the other hashes its fixed output', () => {
    const accessToken = 'jHkWEdUXMU1BwAsC4vtUsZwnNvTIxEl0z9K3vx5KF0Y';
    expect(atHashOf(accessToken, 'RS256')).to.eq('77QmUPtjPfzWtF2AnpK9RQ');
    expect(atHashOf(accessToken, 'ES384')).to.eq('jtAeDp945y1dDqU3nkIVGNZP1HjH_MFs');
    expect(atHashOf(accessToken, 'EdDSA')).to.eq('q7nS86GgvvFaZkzALLWqJYaJIKw2wCDAVfCAsm5CrBM');
  });

  it('exchangeCode form-encodes the client credentials before the Basic encoding', async () => {
    const idp = new FakeIdp();
    idp.on(idp.tokenUrl, () => ({ status: 200, json: { access_token: 'at', token_type: 'Bearer' } }));
    const provider = await providerRequests(idp, { preset: 'github', tokenEndpointAuth: 'client_secret_basic', clientId: 'cl ient+&é', clientSecret: { secret: 'se:cret/ü~*' } });
    await provider.exchangeCode(idp.tokenUrl, { code: 'c', redirectUri: 'https://app.example.test/cb', codeVerifier: 'v' });
    expect(idp.requests[0].headers.authorization).to.eq('Basic Y2wraWVudCUyQiUyNiVDMyVBOTpzZSUzQWNyZXQlMkYlQzMlQkMlN0Uq');
  });
});
