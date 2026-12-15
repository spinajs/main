import 'mocha';
import { expect } from 'chai';
import type { ManifestFragment } from '@spinajs/manifest';
import { analyzePackage } from '../../src/index.js';

const finding = (handler: string, scope: string, widened: string, path = `ReportsController.${handler}`): string =>
  `ReportsController.${handler} is cached by @ResponseCache (scope '${scope}') but reaches a read filtered per principal by .accessible() (Invoice); path: ${path}. With @spinajs/cache-http/orm imported, the response cache keeps nothing for such a request (no stored reply, no 304 before the action), with any scope and also with named tags, and logs one warning per route. Without that import the reply is kept and outlives a permission change by up to its ttl + swr${widened}: import '@spinajs/cache-http/orm' in the app entry (safe, but this warning stays), or remove @ResponseCache from the route.`;

describe('CACHE010 cached replies that read per principal', () => {
  let fragment: ManifestFragment;
  before(async () => {
    fragment = await analyzePackage({ tsconfig: 'test/fixtures/cache-pkg/tsconfig.json', packageRoot: 'test/fixtures/cache-pkg' });
  });

  it('records @ResponseCache with its options', () => {
    const mine = fragment.controllers.find((c) => c.className === 'ReportsController')?.routes.find((r) => r.handler === 'mine');
    expect(mine?.middlewares).to.deep.equal([{ type: 'ResponseCacheMiddleware', decoratorArgs: [{ ttl: '1m', scope: 'shared', sharedBecause: 'one report for all' }] }]);
  });

  it('reports a cached route of any scope whose handler reaches a read scoped by .accessible(), also through a helper, and not a scoped write', () => {
    expect(fragment.diagnostics.filter((d) => d.code === 'CACHE010' && d.message.startsWith('ReportsController.')).map((d) => [d.source?.file, d.source?.line, d.severity, d.message])).to.deep.equal([
      ['src/controllers.ts', 8, 'warning', finding('mine', 'shared', ", and with scope 'shared' the first caller's rows reach every caller")],
      ['src/controllers.ts', 20, 'warning', finding('own', 'principal', '')],
      ['src/controllers.ts', 26, 'warning', finding('team', 'tenant', ", and with scope 'tenant' the first caller's rows reach every caller")],
      ['src/controllers.ts', 39, 'warning', finding('served', 'principal', '', 'ReportsController.served -> scopedInvoices')],
    ]);
  });

  it('reports a route two controllers share once', () => {
    expect(fragment.diagnostics.filter((d) => d.code === 'CACHE010' && d.message.startsWith('Dup'))).to.have.length(1);
  });
});
