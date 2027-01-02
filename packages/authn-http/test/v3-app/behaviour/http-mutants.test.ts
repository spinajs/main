import 'mocha';
import { FakeClock, ORIGIN_PARTNER, bites } from '@spinajs/authn-testing';
import type { ConfigOverrides, HarnessFactory, HttpPort, HttpResponse } from '@spinajs/authn-testing';

import { bootBehaviourApp, httpHarness, shutdownBehaviourApp } from './harness.js';

/** The app started with other `authn.http` settings than the case asks for. */
const withHttpConfig =
  (http: NonNullable<ConfigOverrides['authn']>['http']): HarnessFactory =>
  (ctx) =>
    httpHarness({ ...ctx, config: { ...ctx.config, authn: { ...ctx.config.authn, http: { ...ctx.config.authn?.http, ...http } } } });

const withPort =
  (change: (http: HttpPort) => Partial<HttpPort>): HarnessFactory =>
  async (ctx) => {
    const harness = await httpHarness(ctx);
    const http = harness.http!;
    return { ...harness, http: { ...http, ...change(http) } };
  };

/** The app sees the headers that a guard with the fault would have accepted. */
const withHeaders = (rewrite: (headers: Record<string, string>, appOrigin: string) => Record<string, string>): HarnessFactory =>
  withPort((http) => ({
    send: (req) => http.send({ ...req, headers: rewrite(Object.fromEntries(Object.entries(req.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])), http.origin) }),
  }));

const withResponse = (rewrite: (res: HttpResponse) => HttpResponse): HarnessFactory => withPort((http) => ({ send: async (req) => rewrite(await http.send(req)) }));

describe('HTTP mutation checks', function () {
  this.timeout(60_000);

  before(async () => {
    await bootBehaviourApp();
    // The first server start compiles the scanned controllers, which can use up a case's own limit.
    await (
      await httpHarness({ rule: 'A22', facet: 'A22/http', caseName: 'warm up', clock: new FakeClock(), config: {} })
    ).dispose!();
  });

  after(shutdownBehaviourApp);

  for (const name of ['A22 SR-12 cross-origin cookie POST refused', 'A22 Origin null is refused', 'A22 no Origin and no fetch metadata is refused']) {
    it(`without the CSRF guard fails: ${name}`, () => bites(name, httpHarness, withHttpConfig({ csrf: { enabled: false } })));
  }

  it('an app host matched by prefix fails its case', () =>
    bites(
      'A22 a longer host is another origin',
      httpHarness,
      withHeaders((h, app) => (h.origin && new URL(h.origin).hostname.startsWith(new URL(app).hostname) ? { ...h, origin: app } : h)),
    ));

  it('a listed origin matched by prefix fails its case', () =>
    bites(
      'A22 a longer listed origin is another origin',
      httpHarness,
      withHeaders((h) => (h.origin?.startsWith(ORIGIN_PARTNER) ? { ...h, origin: ORIGIN_PARTNER } : h)),
    ));

  it('accepted same-site fetch metadata fails its case', () =>
    bites(
      'A22 same-site fetch metadata is refused',
      httpHarness,
      withHeaders((h) => (h['sec-fetch-site'] === 'same-site' ? { ...h, 'sec-fetch-site': 'same-origin' } : h)),
    ));

  it('a trusted X-Forwarded-For of any client fails SR-03', () => bites('A05 SR-03 spoofed X-Forwarded-For is ignored', httpHarness, withHttpConfig({ trustProxy: 1 })));

  it('a session cookie that scripts can read fails the flags case', () =>
    bites(
      'A07 the session cookie flags under production',
      httpHarness,
      withResponse((res) => ({ ...res, setCookie: res.setCookie.map((c) => c.replace(/; *HttpOnly/i, '')) })),
    ));
});
