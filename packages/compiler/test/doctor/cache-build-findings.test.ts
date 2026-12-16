import 'mocha';
import { expect } from 'chai';
import type { Diagnostic } from '@spinajs/manifest';
import { cacheCallThatThrows, sharedReplyReadsPerPrincipal } from '../../src/doctor/rules/cache-build-findings.js';
import { fixture, src } from './fixture.js';

const ctx = { cwd: '/fixture', fileExists: () => true, fragmentMtime: () => undefined, libMtime: () => undefined };
const found = (code: string, line: number, pkg = 'fixture-app'): Diagnostic => ({ code, severity: 'warning', message: `${code} at ${line}`, source: src('src/queries.ts', line, pkg) });

describe('cache findings of the build', () => {
  it('repeats the CACHE005 findings of the app and of the packages ownPackages names', () => {
    const m = fixture({ diagnostics: [found('CACHE005', 7), found('HTTP007', 3), found('CACHE005', 9, '@acme/billing'), found('CACHE005', 10, 'other-lib'), found('CACHE005', 12)] });
    expect(cacheCallThatThrows.run(m, ctx)).to.deep.equal([found('CACHE005', 7), found('CACHE005', 12)]);
    expect(cacheCallThatThrows.run(m, { ...ctx, ownPackages: ['@acme/*'] })).to.deep.equal([found('CACHE005', 7), found('CACHE005', 9, '@acme/billing'), found('CACHE005', 12)]);
  });
});

describe('cached replies that read per principal, from the build', () => {
  it("repeats the app's own CACHE010 findings", () => {
    const m = fixture({ diagnostics: [found('CACHE010', 8), found('CACHE005', 7), found('CACHE010', 26, '@acme/reports')] });
    expect(sharedReplyReadsPerPrincipal.run(m, ctx)).to.deep.equal([found('CACHE010', 8)]);
  });
});
