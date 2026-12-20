import 'mocha';
import { expect } from 'chai';

import { canonicalize, parsePolicyIR } from '../src/index.js';
import { docsIR } from './fixtures/docs.js';

describe('parsePolicyIR', () => {
  const minimal = { version: 1, types: {}, permissions: {}, caveats: {}, combine: { default: { algorithm: 'deny-overrides' } }, principal: { ceiling: true, delegation: true, ancestry: 'parent', roles: {} }, opaque: [] };
  const text = (value: unknown): string => JSON.stringify(value);

  it('returns the parsed IR of a file authz:compile wrote', () => {
    expect(parsePolicyIR(text(docsIR()))).to.deep.equal(docsIR());
    expect(parsePolicyIR(canonicalize(docsIR()))).to.deep.equal(JSON.parse(canonicalize(docsIR())));
    expect(parsePolicyIR(text(minimal))).to.deep.equal(minimal);
  });

  it('throws the SyntaxError of JSON.parse on text that is not JSON', () => {
    expect(() => parsePolicyIR('{ not json')).to.throw(SyntaxError);
  });

  it('accepts the optional parts of the top level: combine types and models, an opaque algorithm, a principal that refuses companions', () => {
    for (const ir of [
      { ...minimal, combine: { default: { algorithm: 'permit-overrides', models: ['invoice'] }, types: { doc: { algorithm: 'first-applicable' } } } },
      { ...minimal, combine: { default: { algorithm: { opaque: 'custom' } } } },
      { ...minimal, principal: { ...minimal.principal, companions: 'refuse' } },
    ]) {
      expect(parsePolicyIR(text(ir)), text(ir)).to.deep.equal(ir);
    }
  });

  // validateIR checks references only, so each of these would otherwise be hashed and recorded.
  it('returns undefined for JSON that is not shaped as a policy IR, a stray top-level key included', () => {
    const noOpaque = Object.fromEntries(Object.entries(minimal).filter(([key]) => key !== 'opaque'));
    for (const value of [
      null,
      [],
      'policy',
      { types: {}, permissions: {}, caveats: {}, opaque: [] },
      noOpaque,
      { ...minimal, version: 2 },
      { ...minimal, policyHash: 'deadbeef' },
      { ...minimal, types: [] },
      { ...minimal, permissions: null },
      { ...minimal, caveats: [] },
      { ...minimal, opaque: {} },
      { ...minimal, combine: {} },
      { ...minimal, combine: { default: { algorithm: 'x' } } },
      { ...minimal, combine: { default: { algorithm: 'deny-overrides', extra: 1 } } },
      { ...minimal, combine: { default: { algorithm: 'deny-overrides', models: [1] } } },
      { ...minimal, combine: { default: { algorithm: { opaque: 1 } } } },
      { ...minimal, combine: { default: { algorithm: { opaque: 'custom', extra: 1 } } } },
      { ...minimal, combine: { default: { algorithm: 'deny-overrides' }, types: { doc: { algorithm: 'x' } } } },
      { ...minimal, combine: { default: { algorithm: 'deny-overrides' }, extra: {} } },
      { ...minimal, principal: {} },
      { ...minimal, principal: { ...minimal.principal, ceiling: 'yes' } },
      { ...minimal, principal: { ...minimal.principal, delegation: 1 } },
      { ...minimal, principal: { ...minimal.principal, ancestry: 3 } },
      { ...minimal, principal: { ...minimal.principal, roles: [] } },
      { ...minimal, principal: { ...minimal.principal, extra: true } },
      { ...minimal, principal: { ...minimal.principal, companions: 'allow' } },
    ]) {
      expect(parsePolicyIR(text(value)), text(value)).to.equal(undefined);
    }
  });
});
