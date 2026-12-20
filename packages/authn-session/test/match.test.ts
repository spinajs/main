import { expect } from 'chai';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { UserSession, belongsTo, refFromKey, refMatches } from '../src/index.js';

const me: IdentityRef = { type: 'user', id: 'u1' };
const other: IdentityRef = { type: 'user', id: 'u2' };
const sameIdOtherType: IdentityRef = { type: 'service', id: 'u1' };
const session = (Subject: IdentityRef, Impersonator?: IdentityRef) => new UserSession({ Subject, Impersonator });

describe('session owner matching', () => {
  it('belongsTo counts an impersonator only when asked', () => {
    expect(belongsTo(session(me), me)).to.eq(true);
    expect(belongsTo(session(other, me), me)).to.eq(false);
    expect(belongsTo(session(other, me), me, true)).to.eq(true);
  });

  it('a missing ref matches nothing', () => {
    expect(refMatches(undefined, me)).to.eq(false);
  });

  it('a ref matches by type and id together', () => {
    expect(refMatches(me, me)).to.eq(true);
    expect(refMatches(sameIdOtherType, me)).to.eq(false);
    expect(belongsTo(session(sameIdOtherType), me)).to.eq(false);
    expect(belongsTo(session(other, sameIdOtherType), me, true)).to.eq(false);
  });

  it('refFromKey reads a principal key and refuses anything else', () => {
    expect(refFromKey('user:u1')).to.deep.eq(me);
    expect(refFromKey('u1')).to.eq(undefined);
    expect(refFromKey(null)).to.eq(undefined);
  });
});
