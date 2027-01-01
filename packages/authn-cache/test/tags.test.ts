import 'mocha';
import { expect } from 'chai';
import { credentialTag, identityTag } from '@spinajs/authn/bus';
import type { CredentialChange } from '@spinajs/authn/contracts';
import { credentialBusTags, readCredentialBusTag } from '../src/index.js';

const ALICE = { type: 'user', id: 'alice' };

const CHANGES: readonly CredentialChange[] = [
  { kind: 'token', id: '5f0c6f3e-1d2a-4b7c-9e8f-0a1b2c3d4e5f' },
  { kind: 'key', id: 'svc.key-1' },
  { kind: 'identity', identity: ALICE },
  { kind: 'identity', identity: { type: 'service', id: 'billing:eu:1' } },
  { kind: 'identity', identity: { type: 'odd:type%', id: 'x' } },
  { kind: 'all' },
];

describe('credential changes on the message bus', () => {
  it("puts authn's own cache tag of a change under authn:", () => {
    expect(credentialBusTags({ kind: 'token', id: 't-1' })).to.deep.eq([`authn:${credentialTag('token', 't-1')}`]);
    expect(credentialBusTags({ kind: 'key', id: 'k-1' })).to.deep.eq(['authn:key:k-1']);
    expect(credentialBusTags({ kind: 'identity', identity: ALICE })).to.deep.eq([`authn:${identityTag(ALICE)}`]);
    expect(credentialBusTags({ kind: 'identity', identity: ALICE })).to.deep.eq(['authn:identity:user:alice']);
    expect(credentialBusTags({ kind: 'all' })).to.deep.eq(['authn:all']);
  });

  it('reads every change back from its tag', () => {
    for (const change of CHANGES) {
      const [tag] = credentialBusTags(change);
      expect(readCredentialBusTag(tag), tag).to.deep.eq(change);
    }
  });

  it('reads nothing from any other tag', () => {
    for (const other of ['authn:', 'authn:token:', 'authn:key', 'authn:session:s-1', 'authn:all:x', 'authn:identity:nocolon', 'authn:identity::x', 'authn:identity:user:', 'authz:fs:change:x', 'authz:token:t-1', 'cache:key:k-1', 'any:invoice', 'xauthn:token:t-1']) {
      expect(readCredentialBusTag(other), other).to.eq(undefined);
    }
  });
});
