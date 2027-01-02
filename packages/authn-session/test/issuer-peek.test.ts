import { expect } from 'chai';
import sinon from 'sinon';
import { peekingSessions } from '../src/index.js';
import { MIN, alice, bootIssuer, facts, useFakeClock } from './support.js';

describe('DefaultSessionIssuer.peek: validation without activity', () => {
  const clock = useFakeClock();

  afterEach(() => sinon.restore());

  it('gives the session restore gives', async () => {
    const { issuer } = await bootIssuer();
    const h = await issuer.issue(alice, facts());

    expect(await issuer.peek(h.id)).to.deep.equal(await issuer.restore(h.id));
  });

  it('never slides the idle deadline', async () => {
    const { issuer } = await bootIssuer();
    const h = await issuer.issue(alice, facts());

    clock.advance(29 * MIN);
    expect(await issuer.peek(h.id), 'alive after 29 minutes').to.not.be.null;
    clock.advance(2 * MIN);
    expect(await issuer.peek(h.id), 'the peek at 29 minutes did not slide it').to.be.null;
    expect(await issuer.restore(h.id)).to.be.null;
  });

  it('writes nothing: no touch, lastSeenAt unchanged', async () => {
    const t0 = clock.now().getTime();
    const { issuer, store } = await bootIssuer();
    const h = await issuer.issue(alice, facts());
    const touch = sinon.spy(store, 'touch');

    clock.advance(2 * MIN);
    await issuer.peek(h.id);

    expect(touch.called).to.eq(false);
    expect((await issuer.list(alice))[0].lastSeenAt.getTime()).to.equal(t0);
  });

  it('gives null for an unknown, a revoked or an expired session', async () => {
    const { issuer } = await bootIssuer();
    const revoked = await issuer.issue(alice, facts());
    await issuer.revoke(revoked);
    const expired = await issuer.issue(alice, facts());

    expect(await issuer.peek('kQ7c1d0yYcH1m3S2bA9x_w')).to.be.null;
    expect(await issuer.peek(revoked.id)).to.be.null;
    clock.advance(31 * MIN);
    expect(await issuer.peek(expired.id)).to.be.null;
  });

  it('peekingSessions: a restore inside the scope does not slide, one running beside it still does', async () => {
    const { issuer } = await bootIssuer();
    const peeked = await issuer.issue(alice, facts());
    const used = await issuer.issue(alice, facts());

    clock.advance(29 * MIN);
    const [inside, beside] = await Promise.all([peekingSessions(() => issuer.restore(peeked.id)), issuer.restore(used.id)]);
    expect(inside).to.not.be.null;
    expect(beside).to.not.be.null;

    clock.advance(2 * MIN);
    expect(await issuer.restore(peeked.id)).to.be.null;
    expect(await issuer.restore(used.id)).to.not.be.null;
  });
});
