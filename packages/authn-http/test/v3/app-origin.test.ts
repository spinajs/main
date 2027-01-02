/** `@AppOrigin()`: the origin `POST /auth/logout` hands the logout extensions. */
import 'mocha';
import { expect } from 'chai';
import { bindConfigurationContainer } from '@spinajs/configuration';
import { parseTrustProxy } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { fakeContainer } from '@spinajs/testing';

import { AuthnAppOriginArg } from '../../src/args/authn.js';
import { AuthnRealIp } from '../../src/middleware/client-ip.js';

const HOST = 'app.example.test';
const OWN = `https://${HOST}`;
const FORWARDED = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'public.example.test' };

const requestOf = (headers: Record<string, string> = {}, peer = '203.0.113.9'): Request => ({ headers: { host: HOST, ...headers }, socket: { encrypted: true, remoteAddress: peer }, storage: {} }) as unknown as Request;

class AppRealIp extends AuthnRealIp {
  protected override proxyTrust() {
    return parseTrustProxy(['203.0.113.0/24'], 'test');
  }
}

/** `req` after the app's RealIp ran on it, as the server runs it before any route. */
function throughRealIp(req: Request): Request {
  const realIp = bindConfigurationContainer(new AppRealIp(), fakeContainer({ 'authn.http.trustProxy': 0, 'http.trustProxy': null }));
  realIp.onBefore({ req: req as never, res: {} as never, storage: req.storage });
  return req;
}

async function originOf(req: Request, publicOrigin: string | null = null): Promise<unknown> {
  const arg = bindConfigurationContainer(new AuthnAppOriginArg(), fakeContainer({ 'authn.http.publicOrigin': publicOrigin }));
  return (await arg.extract({ Payload: {} }, [], {} as never, req)).Args;
}

describe('@AppOrigin()', () => {
  it('is the origin of the request without authn.http.publicOrigin', async () => {
    expect(await originOf(requestOf())).to.eq(OWN);
  });

  it('reads forwarded headers only from a proxy the RealIp of the app trusts', async () => {
    expect(await originOf(throughRealIp(requestOf(FORWARDED)))).to.eq('https://public.example.test');
    expect(await originOf(throughRealIp(requestOf(FORWARDED, '198.51.100.7'))), 'another peer').to.eq(OWN);
    expect(await originOf(requestOf(FORWARDED)), 'without RealIp no proxy is trusted').to.eq(OWN);
  });

  it('is undefined when the request gives no valid origin', async () => {
    for (const host of ['evil.example/x', 'a@evil.example', '']) expect(await originOf(requestOf({ host })), host).to.eq(undefined);
  });

  it('is authn.http.publicOrigin when set, whatever Host and X-Forwarded-Host say', async () => {
    for (const headers of [{}, { host: 'evil.example' }, { host: 'evil.example/x' }, FORWARDED] as Record<string, string>[]) {
      expect(await originOf(throughRealIp(requestOf(headers)), 'https://public.example.test'), JSON.stringify(headers)).to.eq('https://public.example.test');
    }
  });
});
