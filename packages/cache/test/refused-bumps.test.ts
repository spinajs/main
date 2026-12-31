import { expect } from 'chai';
import 'mocha';
import { stampBumps } from '../src/index.js';
import { REFUSED_BUMPS_CAP, RefusedBumps } from '../src/refused-bumps.js';
import type { TagBump } from '../src/index.js';

describe('RefusedBumps', () => {
  it('keeps one bump per tag, the latest, and is done once they were sent', async () => {
    const refused = new RefusedBumps(1000, () => 0);
    refused.keep(stampBumps(['a', 'b']));
    const [later] = stampBumps(['a']);
    refused.keep([later]);
    const sent: TagBump[][] = [];
    expect(
      await refused.replay(async (bumps) => {
        sent.push([...bumps]);
      }),
    ).to.eq(true);
    expect(sent.map((bumps) => bumps.map((bump) => bump.tag))).to.deep.eq([['a', 'b']]);
    expect(sent[0][0]).to.eq(later);
    expect(refused.pending).to.eq(false);
  });

  it('keeps everything when the store refuses again', async () => {
    const refused = new RefusedBumps(1000, () => 0);
    refused.keep(stampBumps(['a']));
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
    refused.keep(stampBumps(Array.from({ length: REFUSED_BUMPS_CAP + 1 }, (_, i) => `t${i}`)));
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
    refused.keep(stampBumps(['a']));
    let ack = (): void => undefined;
    const first = refused.replay(() => new Promise<void>((resolve) => (ack = resolve)));
    refused.keep(stampBumps(['a']));
    ack();
    expect(await first).to.eq(false);
    expect(refused.pending).to.eq(true);
  });
});
