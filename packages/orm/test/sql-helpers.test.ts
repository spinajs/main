import * as chai from 'chai';
import 'mocha';
import { InvalidArgument } from '@spinajs/exceptions';

import { everyNthCall, isSqlFragment, rowsAffected, sql } from '../src/sql-helpers.js';

const expect = chai.expect;

describe('sql helpers', () => {
  describe('rowsAffected', () => {
    it('reads RowsAffected', () => {
      expect(rowsAffected({ RowsAffected: 3, LastInsertId: 0 })).to.equal(3);
      expect(rowsAffected({ RowsAffected: 0 })).to.equal(0);
    });

    it('reads an unknown count as 0, never as success', () => {
      for (const r of [undefined, null, [], {}, { RowsAffected: '1' }, { RowsAffected: NaN }]) {
        expect(rowsAffected(r)).to.equal(0);
      }
    });
  });

  describe('sql fragments', () => {
    it('binds values, expands arrays and inlines fragments', () => {
      const inner = sql`b = ${2}`;
      const f = sql`a IN (${[1, 'x']}) AND ${inner} AND ${sql.raw('t.c')} > ${null}`;
      expect(f).to.deep.equal({ sql: 'a IN (?, ?) AND b = ? AND t.c > ?', bindings: [1, 'x', 2, null] });
    });

    it('refuses an empty list', () => {
      expect(() => sql`a IN (${[]})`).to.throw(InvalidArgument);
    });

    it('joins, ANDs and ORs', () => {
      const a = sql`a = ${1}`;
      const b = sql`b = ${2} OR c = ${3}`;
      expect(sql.join([a, b], ', ')).to.deep.equal({ sql: 'a = ?, b = ? OR c = ?', bindings: [1, 2, 3] });
      expect(sql.and([a, b])).to.deep.equal({ sql: '(a = ?) AND (b = ? OR c = ?)', bindings: [1, 2, 3] });
      expect(sql.or([a, b]).sql).to.equal('(a = ?) OR (b = ? OR c = ?)');
      expect(sql.or([a])).to.equal(a);
      expect(sql.or([])).to.equal(sql.FALSE);
      expect(sql.and([])).to.equal(sql.TRUE);
      expect(sql.FALSE.sql).to.equal('1 = 0');
    });

    it('tells a fragment apart', () => {
      expect(isSqlFragment(sql`x`)).to.equal(true);
      for (const v of [null, 'x', [], { sql: 'x' }, { sql: 1, bindings: [] }, new Date()]) {
        expect(isSqlFragment(v)).to.equal(false);
      }
    });
  });

  describe('everyNthCall', () => {
    it('is true on every n-th call', () => {
      const tick = everyNthCall(3);
      expect(Array.from({ length: 7 }, () => tick())).to.deep.equal([false, false, true, false, false, true, false]);
    });

    it('refuses a non-positive n', () => {
      expect(() => everyNthCall(0)).to.throw(InvalidArgument);
    });
  });
});
