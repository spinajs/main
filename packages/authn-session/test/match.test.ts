import { expect } from 'chai';
import { belongsTo, refFromKey, refMatches } from '../src/index.js';
import type { ISession } from '../src/index.js';

const me = { type: 'user', id: 'u1' };
const other = { type: 'user', id: 'u2' };
const session = (Subject: typeof me, Impersonator?: typeof me) => ({ Subject, Impersonator }) as ISession;

describe('session owner matching', () => {
  it('belongsTo counts an impersonator only when asked', () => {
    expect(belongsTo(session(me), me)).to.eq(true);
    expect(belongsTo(session(other, me), me)).to.eq(false);
    expect(belongsTo(session(other, me), me, true)).to.eq(true);
  });

  it('a missing ref matches nothing', () => {
    expect(refMatches(undefined, me)).to.eq(false);
  });

  it('refFromKey reads a principal key and refuses anything else', () => {
    expect(refFromKey('user:u1')).to.deep.eq(me);
    expect(refFromKey('u1')).to.eq(undefined);
    expect(refFromKey(null)).to.eq(undefined);
  });
});
