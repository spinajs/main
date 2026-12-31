import 'mocha';
import { expect, use } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { UnexpectedServerError } from '@spinajs/exceptions';

import { ConnectionLoop } from '../src/index.js';

use(chaiAsPromised);

const DOWN = /Queue connection main is down and does not reconnect/;

describe('connection loop', () => {
  let loop: ConnectionLoop;
  let dials: Array<PromiseWithResolvers<void>>;

  const redial = (): Promise<void> => {
    const dial = Promise.withResolvers<void>();
    dials.push(dial);
    return dial.promise;
  };

  beforeEach(() => {
    loop = new ConnectionLoop('main');
    dials = [];
  });

  it('releases who waited for the first connect, and answers at once from then on', async () => {
    const waiting = loop.whenReady();
    expect(loop.IsUp).to.eq(false);

    loop.up();

    await waiting;
    await loop.whenReady(1);
    expect(loop.IsUp).to.eq(true);
  });

  it('rejects after the limit, while a caller without one goes on waiting', async () => {
    const patient = loop.whenReady();
    await expect(loop.whenReady(5)).to.be.rejectedWith(UnexpectedServerError, 'Timeout waiting for queue connection main to become ready');

    loop.up();
    await patient;
  });

  it('starts one redial for two close events, and none before the connection was up', () => {
    loop.lost(redial);
    expect(dials).to.have.length(0);

    loop.up();
    loop.lost(redial);
    loop.lost(redial);
    expect(dials).to.have.length(1);
  });

  it('holds callers during the redial until the connection is up again', async () => {
    loop.up();
    loop.lost(redial);
    const waiting = loop.whenReady();
    await expect(loop.whenReady(5)).to.be.rejectedWith(/Timeout/);

    loop.up();
    await waiting;
  });

  it('redials a drop in the same turn as the reconnect, before the first redial has settled', () => {
    loop.up();
    loop.lost(redial);
    loop.up();
    loop.lost(redial);

    expect(dials).to.have.length(2);
    expect(loop.IsUp).to.eq(false);
  });

  it('refuses callers when reconnect is off, until someone else connects', async () => {
    loop.up();
    loop.lost();
    await expect(loop.whenReady()).to.be.rejectedWith(UnexpectedServerError, DOWN);

    loop.up();
    await loop.whenReady();
  });

  it('refuses callers when the redial gives up, those who waited too', async () => {
    loop.up();
    loop.lost(redial);
    const waiting = loop.whenReady();
    dials[0].reject(new Error('deactivated'));

    await expect(waiting).to.be.rejectedWith(DOWN);
    await expect(loop.whenReady()).to.be.rejectedWith(DOWN);
  });

  it('ends the redial and rejects who waits and who asks later with the reason', async () => {
    const reason = new UnexpectedServerError('disposed');
    let signal: AbortSignal | undefined;
    loop.up();
    loop.lost((s) => {
      signal = s;
      return redial();
    });
    const waiting = loop.whenReady();

    loop.end(reason);

    expect(signal?.reason).to.eq(reason);
    await expect(waiting).to.be.rejectedWith('disposed');
    await expect(loop.whenReady()).to.be.rejectedWith('disposed');
  });

  it('stays ended when a connect comes late', async () => {
    loop.end(new Error('disposed'));

    loop.up();
    loop.lost(redial);

    expect(loop.IsUp).to.eq(false);
    expect(dials).to.have.length(0);
    await expect(loop.whenReady()).to.be.rejectedWith('disposed');
  });
});
