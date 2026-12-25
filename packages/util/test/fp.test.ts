import chaiAsPromised from 'chai-as-promised';
import * as chai from 'chai';
import { expect } from 'chai';

import { _concurrent } from '../src/index.js';

chai.use(chaiAsPromised);

describe('fp', () => {
  describe('_concurrent', () => {
    it('maps with at most `concurrency` callbacks in flight, preserving order', async () => {
      let active = 0;
      let maxActive = 0;

      const res = await _concurrent(async (v: number) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return v * 2;
      }, 2)([1, 2, 3, 4, 5]);

      expect(res).to.deep.eq([2, 4, 6, 8, 10]);
      expect(maxActive).to.be.at.most(2);
      expect(maxActive).to.be.at.least(2);
    });

    it('concurrency 1 behaves serially', async () => {
      let active = 0;
      let maxActive = 0;

      const res = await _concurrent(async (v: number) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 2));
        active--;
        return v + 1;
      }, 1)([1, 2, 3]);

      expect(res).to.deep.eq([2, 3, 4]);
      expect(maxActive).to.eq(1);
    });

    it('concurrency larger than input works', async () => {
      const res = await _concurrent(async (v: number) => v * v, 10)([1, 2, 3]);
      expect(res).to.deep.eq([1, 4, 9]);
    });

    it('preserves order even when later items finish first', async () => {
      const res = await _concurrent(async (v: number) => {
        await new Promise((r) => setTimeout(r, v));
        return v;
      }, 3)([30, 5, 15]);

      expect(res).to.deep.eq([30, 5, 15]);
    });

    it('rejects when a callback fails', async () => {
      await expect(
        _concurrent(async (v: number) => {
          if (v === 2) throw new Error('boom');
          return v;
        }, 2)([1, 2, 3]),
      ).to.be.rejectedWith('boom');
    });

    it('throws descriptive error on non-array input', () => {
      expect(() => _concurrent(async (v: number) => v, 2)(undefined as any)).to.throw(/_concurrent/);
    });

    it('throws on invalid concurrency', () => {
      expect(() => _concurrent(async (v: number) => v, 0)).to.throw(/concurrency/);
      expect(() => _concurrent(async (v: number) => v, -1)).to.throw(/concurrency/);
      expect(() => _concurrent(async (v: number) => v, 1.5)).to.throw(/concurrency/);
    });
  });
});
