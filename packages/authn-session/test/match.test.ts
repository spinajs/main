import { expect } from 'chai';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { UserSession, belongsTo } from '../src/index.js';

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

  it('a session without an impersonator matches nobody else', () => {
    expect(belongsTo(session(other), me, true)).to.eq(false);
  });

  it('matches by type and id together', () => {
    expect(belongsTo(session(sameIdOtherType), me)).to.eq(false);
    expect(belongsTo(session(other, sameIdOtherType), me, true)).to.eq(false);
  });
});
