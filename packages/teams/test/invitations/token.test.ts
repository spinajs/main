import * as chai from 'chai';
import 'mocha';

import { AuthzConfigError } from '@spinajs/authz';

import { invitationTokenHash, newInvitationToken, readInvitationSecret } from '../../src/invitations/token.js';
import { timingSafeEqualStr } from '@spinajs/util/crypto';

const expect = chai.expect;
const SECRET = 'x'.repeat(32);

describe('invitation tokens', () => {
  it('are 32 random bytes, base64url, stored only as a keyed hash', () => {
    const a = newInvitationToken();
    expect(a).to.match(/^[A-Za-z0-9_-]{43}$/);
    expect(newInvitationToken()).to.not.equal(a);
    const h = invitationTokenHash(SECRET, a);
    expect(h).to.match(/^v1:[0-9a-f]{64}$/);
    expect(invitationTokenHash(SECRET, a)).to.equal(h);
    expect(invitationTokenHash('y'.repeat(32), a)).to.not.equal(h);
    expect(timingSafeEqualStr(h, invitationTokenHash(SECRET, a))).to.equal(true);
    expect(timingSafeEqualStr(h, 'v1:00')).to.equal(false);
  });

  it('hashes to fixed vectors and compares them', () => {
    const vectors: [string, string, string][] = [
      ['secret-secret-secret-secret-0123', 'abc', 'v1:a22326570a31c5f58cba704f2808eb9c175f7b83f86ce52efb06d8fb5f34cb1b'],
      ['k'.repeat(40), 'Zm9v-_YmFy', 'v1:3576a1e99cce8cc215540932ceb1b90cebccdd236f52588cb14b1cc0e8d28ec6'],
      ['ünï-secret-ünï-secret-ünï-secret', 'tökén', 'v1:6c55a89030c142320909c00c6ffe9477f27f23f88ec5dbab34b8b86cf2c1d063'],
    ];
    for (const [secret, token, hash] of vectors) {
      expect(invitationTokenHash(secret, token)).to.equal(hash);
      expect(timingSafeEqualStr(hash, invitationTokenHash(secret, token))).to.equal(true);
      expect(timingSafeEqualStr(hash, hash.slice(0, -1) + '0')).to.equal(false);
    }
    expect(timingSafeEqualStr('abc', 'abcd')).to.equal(false);
  });

  it('needs a secret of at least 32 characters', () => {
    expect(readInvitationSecret(SECRET)).to.equal(SECRET);
    expect(() => readInvitationSecret(undefined)).to.throw(AuthzConfigError, /teams\.invitations\.secret/);
    expect(() => readInvitationSecret('short')).to.throw(AuthzConfigError);
  });
});
