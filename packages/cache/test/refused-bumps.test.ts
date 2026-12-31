import { expect } from 'chai';
import 'mocha';
import { REFUSED_BUMPS_CAP, RefusedBumps } from '../src/refused-bumps.js';

describe('RefusedBumps', () => {
  it('sends every tag once and is done then', async () => {
    const refused = new RefusedBumps(1000, () => 0);
    refused.keep(['a', 'b']);
    refused.keep(['a']);
    const sent: string[][] = [];
    expect(
      await refused.replay(async (tags) => {
        sent.push([...tags]);
      }),
    ).to.eq(true);
    expect(sent).to.deep.eq([['a', 'b']]);
    expect(refused.pending).to.eq(false);
  });

  it('keeps everything when the store refuses again', async () => {
    const refused = new RefusedBumps(1000, () => 0);
    refused.keep(['a']);
    const down = new Error('down');
    let error: unknown;
    await refused
      .replay(async () => {
        throw down;
      })
      .catch((caught: unknown) => {
        error = caught;
      });
    expect(error).to.eq(down);
    expect(refused.pending).to.eq(true);
  });

  // Fails without a cap (the first replay answers true) and when a dropped tag is forgotten before maxTtl has passed.
  it('past its cap keeps the store unused until maxTtl after the last bump it could not keep', async () => {
    let now = 0;
    const refused = new RefusedBumps(1000, () => now);
    refused.keep(Array.from({ length: REFUSED_BUMPS_CAP + 1 }, (_, i) => `t${i}`));
    const send = async (): Promise<void> => undefined;
    expect(await refused.replay(send)).to.eq(false);
    now = 999;
    expect(await refused.replay(send)).to.eq(false);
    now = 1000;
    expect(await refused.replay(send)).to.eq(true);
  });

  // Fails when a send that is acknowledged late clears a newer bump of the same tag that was kept meanwhile.
  it('keeps a bump of a tag kept while an older bump of that tag was on its way', async () => {
    const refused = new RefusedBumps(1000, () => 0);
    refused.keep(['a']);
    let ack = (): void => undefined;
    const first = refused.replay(() => new Promise<void>((resolve) => (ack = resolve)));
    refused.keep(['a']);
    ack();
    expect(await first).to.eq(false);
    expect(refused.pending).to.eq(true);
  });
});
