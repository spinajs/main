import assert from 'node:assert/strict';
import 'mocha';

import { ALL_CREDENTIALS_TAG, AUTHN_TAG_PREFIX, credentialTag, identityTag } from '../../src/contracts/index.js';

describe('credential tags', () => {
  it('keep the text that processes of an older version send and read', () => {
    assert.deepStrictEqual(
      [credentialTag('token', 't-1'), credentialTag('key', 'k-1'), identityTag({ type: 'user', id: 'alice' }), identityTag({ type: 'odd:type%', id: 'x' }), ALL_CREDENTIALS_TAG, AUTHN_TAG_PREFIX],
      ['authn:token:t-1', 'authn:key:k-1', 'authn:identity:user:alice', 'authn:identity:odd%3Atype%25:x', 'authn:all', 'authn:'],
    );
  });

  it('never give a token, a key and identities that differ in type or id the same tag', () => {
    const tags = [credentialTag('token', 'x'), credentialTag('key', 'x'), identityTag({ type: 'user', id: 'x' }), identityTag({ type: 'service', id: 'x' }), identityTag({ type: 'user', id: 'y' }), identityTag({ type: 'user:x', id: '' })];
    assert.strictEqual(new Set(tags).size, tags.length);
  });
});
