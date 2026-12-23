import assert from 'node:assert/strict';
import 'mocha';
import type { AdmissionVerdict, ProvisionHints } from '@spinajs/authn';

declare module '@spinajs/authn/contracts' {
  interface ProvisionHints {
    readonly company?: { readonly id: string; readonly directory: string };
  }
}

describe('authn: ProvisionHints declaration merging (Decision 8)', () => {
  it('a member added through @spinajs/authn/contracts types a verdict built from the root export', () => {
    const verdict: AdmissionVerdict = { allow: true, provision: true, hints: { via: 'company', company: { id: 'acme', directory: 'entra' } } };
    const hints: ProvisionHints | undefined = verdict.allow ? verdict.hints : undefined;
    assert.equal(hints?.company?.directory, 'entra');
  });
});
