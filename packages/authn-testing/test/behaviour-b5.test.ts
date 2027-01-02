import 'mocha';
import { bites, runAuthnBehaviour } from '../src/behaviour/index.js';
import type { HarnessContext, HarnessFactory } from '../src/behaviour/index.js';
import type { Harness } from '../src/harness/index.js';
import { ORIGIN_PARTNER } from '../src/behaviour/steps.js';
import { referenceHttpHarness } from './reference/http-app.js';

runAuthnBehaviour(['A22'], (ctx) => referenceHttpHarness(ctx), { title: 'reference http app: A22/http', facets: ['A22/http'], claim: ['A22/http'] });

const bitesAll = async (names: readonly string[], good: HarnessFactory, bad: HarnessFactory): Promise<void> => {
  for (const name of names) {
    await bites(name, good, bad);
  }
};

describe('A22 mutant: the CSRF guard is off', () => {
  const off = (ctx: HarnessContext): Harness => referenceHttpHarness({ ...ctx, config: { ...ctx.config, authn: { ...ctx.config.authn, http: { csrf: { enabled: false } } } } });

  it('fails the refusal cases', () => bitesAll(['A22 SR-12 cross-origin cookie POST refused', 'A22 Origin null is refused', 'A22 no Origin and no fetch metadata is refused'], (ctx) => referenceHttpHarness(ctx), off));
});

describe('A22 mutants seen through the request headers', () => {
  /** The reference app behind a wrapper that rewrites the headers to what the mutant's guard would have seen. */
  const viaHeaders =
    (rewrite: (headers: Record<string, string>, appOrigin: string) => Record<string, string>) =>
    (ctx: HarnessContext): Harness => {
      const base = referenceHttpHarness(ctx);
      const http = base.http!;
      return { ...base, http: { ...http, send: (req) => http.send({ ...req, headers: rewrite(Object.fromEntries(Object.entries(req.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])), http.origin) }) } };
    };

  it('fails when the origin is matched by prefix', () =>
    bites(
      'A22 a longer host is another origin',
      (ctx) => referenceHttpHarness(ctx),
      viaHeaders((h, app) => (h['origin']?.startsWith(app) ? { ...h, origin: app } : h)),
    ));

  it('fails when a listed origin is matched by prefix', () =>
    bites(
      'A22 a longer listed origin is another origin',
      (ctx) => referenceHttpHarness(ctx),
      viaHeaders((h) => (h['origin']?.startsWith(ORIGIN_PARTNER) ? { ...h, origin: ORIGIN_PARTNER } : h)),
    ));

  it('fails when same-site fetch metadata is accepted', () =>
    bites(
      'A22 same-site fetch metadata is refused',
      (ctx) => referenceHttpHarness(ctx),
      viaHeaders((h) => (h['sec-fetch-site'] === 'same-site' ? { ...h, 'sec-fetch-site': 'same-origin' } : h)),
    ));
});
