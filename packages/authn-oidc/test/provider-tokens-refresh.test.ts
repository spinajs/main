import { expect } from 'chai';
import 'mocha';
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { MemoryNonceStore } from '@spinajs/authn';
import { UnexpectedServerError } from '@spinajs/exceptions';

import { OidcProvider } from '../src/provider.js';
import { clientSecretOf } from '../src/token/client-secret.js';
import { OidcGrantRefused, grantRefusalOf, refreshTokens } from '../src/token/refresh.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeIdp } from './support/fake-idp.js';
import { readOidcOptions } from './support/oidc-config.js';

async function thrown(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    if (e instanceof Error) return e;
    return expect.fail('expected an Error');
  }
  return expect.fail('expected a rejection');
}

describe('authn-oidc: refresh grant', () => {
  const grant = (idp: FakeIdp, refreshToken: string, scopes?: string[]) => ({ endpoint: idp.tokenUrl, clientId: FAKE_CLIENT_ID, clientSecret: FAKE_CLIENT_SECRET, auth: 'client_secret_basic' as const, refreshToken, ...(scopes ? { scopes } : {}) });

  it('sends grant_type=refresh_token with the scope and reads the rotated set', async () => {
    const idp = new FakeIdp();
    idp.refreshTokens.set('rt-1', { scope: 'files.read' });
    const set = await refreshTokens(idp, grant(idp, 'rt-1', ['Files.Read', 'offline_access']));
    expect(idp.requests.at(-1)!.form).to.deep.eq({ grant_type: 'refresh_token', refresh_token: 'rt-1', scope: 'Files.Read offline_access' });
    expect(set.refreshToken).to.be.a('string').and.not.eq('rt-1');
    expect(set.expiresIn).to.eq(3600);
    expect(set.scope).to.deep.eq(['Files.Read', 'offline_access']);
  });

  it('sends no scope when none is asked for, and the provider answers the stored one', async () => {
    const idp = new FakeIdp();
    idp.refreshTokens.set('rt-1', { scope: 'files.read' });
    const set = await refreshTokens(idp, grant(idp, 'rt-1', []));
    expect(idp.requests.at(-1)!.form).to.deep.eq({ grant_type: 'refresh_token', refresh_token: 'rt-1' });
    expect(set.scope).to.deep.eq(['files.read']);
  });

  it('client_secret_post puts the client into the form', async () => {
    const idp = new FakeIdp();
    idp.refreshTokens.set('rt-1', { scope: 'files.read' });
    await refreshTokens(idp, { ...grant(idp, 'rt-1'), auth: 'client_secret_post' });
    const req = idp.requests.at(-1)!;
    expect(req.form).to.deep.eq({ grant_type: 'refresh_token', refresh_token: 'rt-1', client_id: FAKE_CLIENT_ID, client_secret: FAKE_CLIENT_SECRET });
    expect(req.headers.authorization).to.eq(undefined);
  });

  it('a 400 with an error body is OidcGrantRefused carrying error and error_codes, never the token', async () => {
    const idp = new FakeIdp();
    idp.refreshError = { error: 'invalid_grant', error_description: 'AADSTS65001: consent', error_codes: [65001] };
    let err: unknown;
    try {
      await refreshTokens(idp, grant(idp, 'rt-secret'));
    } catch (e) {
      err = e;
    }
    expect(err).to.be.instanceOf(OidcGrantRefused);
    expect((err as OidcGrantRefused).error).to.eq('invalid_grant');
    expect((err as OidcGrantRefused).errorCodes).to.deep.eq([65001]);
    expect(String((err as Error).message)).not.to.contain('rt-secret');
  });

  it('a transport failure or a 5xx is UnexpectedServerError', async () => {
    const idp = new FakeIdp();
    idp.fail(idp.tokenUrl);
    let err: unknown;
    try {
      await refreshTokens(idp, grant(idp, 'rt'));
    } catch (e) {
      err = e;
    }
    expect(err).to.be.instanceOf(Error);
    idp.on(idp.tokenUrl, () => ({ status: 503, json: {} }));
    try {
      await refreshTokens(idp, grant(idp, 'rt'));
    } catch (e) {
      err = e;
    }
    expect(err).to.be.instanceOf(UnexpectedServerError);
  });

  it('a 200 without a Bearer access token is UnexpectedServerError', async () => {
    const idp = new FakeIdp();
    idp.on(idp.tokenUrl, () => ({ status: 200, json: { access_token: 'a', token_type: 'mac' } }));
    expect(await thrown(refreshTokens(idp, grant(idp, 'rt')))).to.be.instanceOf(UnexpectedServerError);
    idp.on(idp.tokenUrl, () => ({ status: 200, json: { token_type: 'Bearer' } }));
    expect(await thrown(refreshTokens(idp, grant(idp, 'rt')))).to.be.instanceOf(UnexpectedServerError);
  });

  it('neither the refresh token nor the client secret reaches a thrown error, whatever the provider echoes', async () => {
    const token = `rt-do-not-print-${'0123456789abcdef'.repeat(6)}`;
    // Entra's shape: 40 characters of [A-Za-z0-9~._-].
    const secret = 'Zq18Q~f3Vb.Kp_Wt-9xYhN2mLcRs7DgUeJa4oTiB';
    const echo = `refresh_token=${token}&client_secret=${secret}`;
    const echoedError = [secret, `bad ${secret}`, `bad ${secret.slice(0, 30)}`, token.slice(0, 64), token.slice(16, 40), `rt=${token.slice(0, 60)}`];
    const answers = [
      { status: 400, json: { error: 'invalid_grant', error_description: echo, error_codes: [70008], error_uri: echo } },
      { status: 401, json: { error: 'invalid_client', error_description: echo } },
      { status: 400, json: { error: echo.repeat(4), error_description: echo } },
      { status: 500, json: { error: 'server_error', error_description: echo } },
      { status: 200, json: { access_token: 'a', token_type: 'Bearer', refresh_token: 7, error_description: echo } },
      ...echoedError.flatMap((error) => [400, 401].map((status) => ({ status, json: { error, error_codes: [65001] } }))),
    ];
    for (const answer of answers) {
      for (const auth of ['client_secret_basic', 'client_secret_post'] as const) {
        const idp = new FakeIdp();
        idp.on(idp.tokenUrl, () => answer);
        const err = await thrown(refreshTokens(idp, { ...grant(idp, token), clientSecret: secret, auth }));
        for (const text of [err.message, String(err), err.stack ?? '', JSON.stringify(err), inspect(err, { depth: 5 })]) {
          expect(text).not.to.contain(token.slice(16, 40));
          expect(text).not.to.contain(secret.slice(8, 24));
        }
        if (echoedError.includes(String(answer.json.error))) {
          expect(err).not.to.be.instanceOf(OidcGrantRefused);
          expect(err).to.be.instanceOf(UnexpectedServerError);
        }
      }
    }
  });

  it('the registered error codes stay refusals with random credentials', async () => {
    for (const error of ['invalid_grant', 'interaction_required', 'consent_required', 'invalid_client']) {
      for (let i = 0; i < 25; i++) {
        const idp = new FakeIdp();
        idp.on(idp.tokenUrl, () => ({ status: 400, json: { error } }));
        const g = { ...grant(idp, randomBytes(48).toString('base64url')), clientSecret: randomBytes(30).toString('base64url') };
        const err = await thrown(refreshTokens(idp, g));
        expect(err).to.be.instanceOf(OidcGrantRefused);
        expect((err as OidcGrantRefused).error).to.eq(error);
      }
    }
  });

  describe('grantRefusalOf', () => {
    it('reads error and the integer error_codes of a 400 or a 401', () => {
      const refused = grantRefusalOf(400, { error: 'invalid_grant', error_codes: [65001, '70000', 1.5, 50076] });
      expect(refused).to.be.instanceOf(OidcGrantRefused);
      expect(refused!.error).to.eq('invalid_grant');
      expect(refused!.errorCodes).to.deep.eq([65001, 50076]);
      expect(refused!.message).to.eq('authn-oidc: the token endpoint refused the grant: invalid_grant');
      expect(grantRefusalOf(401, { error: 'invalid_client' })!.errorCodes).to.deep.eq([]);
    });

    it('is null for another status, a body without an error code, or an error that is no short printable code', () => {
      expect(grantRefusalOf(200, { error: 'invalid_grant' })).to.eq(null);
      expect(grantRefusalOf(403, { error: 'invalid_grant' })).to.eq(null);
      expect(grantRefusalOf(500, { error: 'server_error' })).to.eq(null);
      expect(grantRefusalOf(400, null)).to.eq(null);
      expect(grantRefusalOf(400, [{ error: 'invalid_grant' }])).to.eq(null);
      expect(grantRefusalOf(400, { error: 42 })).to.eq(null);
      expect(grantRefusalOf(400, { error: '' })).to.eq(null);
      expect(grantRefusalOf(400, { error: 'x'.repeat(65) })).to.eq(null);
      expect(grantRefusalOf(400, { error: 'invalid\ngrant' })).to.eq(null);
    });
  });

  it('clientSecretOf answers the configured client secret', async () => {
    const idp = new FakeIdp();
    const options = readOidcOptions({ providers: { kit: { issuer: idp.issuer, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET } } } }, 'test').providers.get('kit')!;
    expect(await clientSecretOf(new OidcProvider(options, idp, new MemoryNonceStore(), true), new Date())).to.eq(FAKE_CLIENT_SECRET);
  });
});
