import 'mocha';
import { expect } from 'chai';
import { LogCursor, MAX_GAPS } from '../src/cursor.js';
import type { TagLogRow } from '../src/index.js';

const row = (seq: number): TagLogRow => ({ seq, tag: `t${seq}`, stamp: `s${seq}`, origin: 'o', createdAt: 0 });

describe('LogCursor', () => {
  it('takes the rows past it in sequence order and opens a gap for every sequence skipped', () => {
    const cursor = new LogCursor(1);

    expect(cursor.accept([row(5), row(3)], 0).map((r) => r.seq)).to.deep.eq([3, 5]);
    expect(cursor.applied).to.eq(5);
    expect(cursor.gaps()).to.deep.eq([2, 4]);
  });

  it('takes a late row once and closes its gap', () => {
    const cursor = new LogCursor(1);
    cursor.accept([row(5), row(3)], 0);

    expect(cursor.accept([row(4)], 10).map((r) => r.seq)).to.deep.eq([4]);
    expect(cursor.accept([row(4), row(3)], 20)).to.deep.eq([]);
    expect(cursor.gaps()).to.deep.eq([2]);
  });

  it('gives up the gaps missed for longer than the window', () => {
    const cursor = new LogCursor(0);
    cursor.accept([row(1)], 0);
    cursor.accept([row(4)], 0);
    cursor.accept([row(7)], 100);

    expect(cursor.expire(1000, 950)).to.eq(2);
    expect(cursor.gaps()).to.deep.eq([5, 6]);
  });

  it(`keeps at most ${MAX_GAPS} gaps, the newest`, () => {
    const cursor = new LogCursor(0);
    cursor.accept([row(MAX_GAPS + 10)], 0);

    expect(cursor.gaps()).to.have.length(MAX_GAPS);
    expect(cursor.gaps()[0]).to.eq(10);
  });

  it('trims the oldest gaps past the cap, and gives the dropped ones up', () => {
    const cursor = new LogCursor(0);
    cursor.accept([row(1)], 0);
    cursor.accept([row(6000)], 0);
    cursor.accept([row(12_000)], 1);

    expect(cursor.gaps()).to.have.length(MAX_GAPS);
    expect(cursor.gaps()[0]).to.eq(1999);
    expect(cursor.expire(1, 1000)).to.eq(1997);
  });

  it('counts the sequences skipped past the cap only once the tail has taken a row', () => {
    const cursor = new LogCursor(0);
    cursor.accept([row(50_000)], 0);

    expect(cursor.expire(0, 1000)).to.eq(0);
    cursor.accept([row(70_000)], 0);
    // 50001-59999 skipped past the cap; the 10000 gaps of the first jump trimmed are not counted
    expect(cursor.expire(0, 1000)).to.eq(9_999);
  });

  it('reads the gaps of its first jump again for the window, and does not count them when it gives them up', () => {
    const cursor = new LogCursor(0);
    cursor.accept([row(50_000)], 0);

    expect(cursor.gaps()).to.have.length(MAX_GAPS);
    expect(cursor.expire(2000, 1000)).to.eq(0);
    expect(cursor.gaps()).to.deep.eq([]);
    cursor.accept([row(50_002)], 2000);
    expect(cursor.expire(4000, 1000)).to.eq(1);
  });

  it('counts the gaps below the first row of a tail that started inside a log, as sequences in flight at its start', () => {
    const cursor = new LogCursor(10);
    cursor.accept([row(13)], 0);

    expect(cursor.expire(2000, 1000)).to.eq(2);
  });
});
