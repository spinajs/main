import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { ModelBase, QueryMiddleware } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { historyOf } from '@spinajs/orm-history';
import { ReplayHistory } from '@spinajs/replay';
import type { ReplayChange } from '@spinajs/replay';

import { HistoryChangeReader, ReplayReadInTransaction, declareReplayState, registerReplayState } from '../src/index.js';
import { DIALECTS, DOCS, ReplayDb, SqliteBin, SqliteDoc, SqliteNote, WINDOW, doc, entityOf, failure, pause, world } from './support/db.js';

function one(changes: ReadonlyMap<string, ReplayChange>, key: string): ReplayChange {
  const change = changes.get(key);
  if (change === undefined) throw new Error(`no change of ${key}`);
  return change;
}

describe('HistoryChangeReader', function () {
  this.timeout(120_000);
  let db: ReplayDb;
  const reader = new HistoryChangeReader();

  before(async () => {
    db = await ReplayDb.open();
  });

  after(async () => {
    await db?.close();
  });

  for (const dialect of DIALECTS) {
    describe(dialect, () => {
      const model = DOCS[dialect];
      const entity = entityOf(dialect);
      let t: Date;

      beforeEach(async () => {
        await db.reset(dialect);
        await db.cover(model);
        t = await world(model);
      });

      it('maps the row entries after an instant to changes, strictly after it, in seq order', async () => {
        const changes = await reader.afterInstant(entity, t, { limit: 100 });
        expect(changes.map(({ key, op, image, before }) => ({ key, op, image, before }))).to.deep.equal([
          { key: 'k1', op: 'put', image: doc('k1', 'ann', 'final'), before: doc('k1', 'ann') },
          { key: 'k2', op: 'add', image: doc('k2', 'bob'), before: null },
          { key: 'k3', op: 'remove', image: doc('k3', 'ann'), before: doc('k3', 'ann') },
          { key: 'k7', op: 'put', image: doc('k7', 'bob'), before: doc('k7', 'ann') },
        ]);
        expect(changes.every((c) => c.entity === entity && c.at.getTime() > t.getTime())).to.equal(true);
        expect(await reader.afterInstant(entity, changes[3].at, { limit: 100 })).to.deep.equal([]);
      });

      it('reads pages of at most 1000 and goes on after a cursor, so a scan ends only on an empty page', async () => {
        await model.insert(Array.from({ length: 1001 }, (_, i) => doc(`n${String(i).padStart(4, '0')}`, 'ann')));
        const first = await reader.afterInstant(entity, t, { limit: 10_000 });
        expect(first).to.have.length(1000);
        const rest = await reader.afterInstant(entity, t, { limit: 10_000, after: first[999].seq });
        expect(rest).to.have.length(5);
        expect(await reader.afterInstant(entity, t, { limit: 10_000, after: rest[4].seq })).to.deep.equal([]);
        const history = await ReplayHistory.load(reader, t, [entity], { maxChanges: 50_000, maxKeys: 5_000, window: WINDOW });
        expect(history.changes).to.equal(1005);
      });

      it('answers the last change of each key, at or before an instant when one is given', async () => {
        expect([...(await reader.latest(entity, ['k1', 'k4']))].map(([key, c]) => `${key}:${c.op}`)).to.deep.equal(['k1:put']);
        const inserted = one(await reader.latest(entity, ['k1'], t), 'k1');
        expect(inserted).to.deep.include({ op: 'add', image: doc('k1', 'ann') });
        expect(one(await reader.latest(entity, ['k1'], inserted.at), 'k1').seq).to.equal(inserted.seq);
      });

      it('hands a forgotten key on without an image', async () => {
        await historyOf(model).forget('k1');
        expect(one(await reader.latest(entity, ['k1']), 'k1')).to.deep.include({ op: 'put', image: null, before: null });
      });

      it('reads the current rows and the coverage of the entity', async () => {
        expect([...(await reader.current(entity, ['k1', 'k3']))]).to.deep.equal([['k1', doc('k1', 'ann', 'final')]]);
        expect([...(await reader.currentWhere(entity, { owner: 'bob' }, 10)).keys()]).to.deep.equal(['k2', 'k5', 'k7']);
        expect((await reader.coveredSince(entity))?.getTime()).to.be.below(t.getTime());
      });

      it('asks for every scope on each read that rebuilds rows or answers a state', async () => {
        class RefuseUnconfined extends QueryMiddleware {
          afterQueryCreation(): void {}
          beforeQueryExecution(query: QueryBuilder): void {
            if (query.Context.unconfined !== undefined) throw new Error(`refused: ${query.Context.unconfined}`);
          }
          afterQueryExecution(): void {}
        }
        const reads: Record<string, () => Promise<unknown>> = {
          afterInstant: () => reader.afterInstant(entity, t, { limit: 100 }),
          latest: () => reader.latest(entity, ['k1']),
          'latest at an instant': () => reader.latest(entity, ['k1'], t),
          coveredSince: () => reader.coveredSince(entity),
        };
        DI.register(RefuseUnconfined).as(QueryMiddleware);
        DI.uncache(Array.ofType(QueryMiddleware));
        try {
          for (const [name, read] of Object.entries(reads)) {
            const refused = await failure(read());
            expect(refused instanceof Error ? refused.message : refused, name).to.match(/^refused: audit trail /);
          }
        } finally {
          DI.unregister(RefuseUnconfined);
          DI.uncache(RefuseUnconfined);
          DI.uncache(Array.ofType(QueryMiddleware));
        }
      });

      it('refuses an entity no model is registered for, and a read inside a transaction', async () => {
        expect(await failure(reader.latest('rp_nothing', ['x'])))
          .to.be.instanceOf(InvalidOperation)
          .with.property('message', 'replay-orm: no model is registered for replay under the entity rp_nothing; register it with registerReplayState');
        const refused = await failure(db.driver(dialect).transaction(() => reader.coveredSince(entity)));
        expect(refused).to.be.instanceOf(ReplayReadInTransaction).with.property('message', `replay-orm: refused to read ${entity} inside a transaction open on the connection ${dialect}; replay outside it`);
      });

      it('refuses a history read under another entity than the model is tracked under', async () => {
        declareReplayState(model, { entity: `${entity}_alias` });
        expect(await failure(reader.afterInstant(`${entity}_alias`, t, { limit: 100 })))
          .to.be.instanceOf(InvalidOperation)
          .with.property('message')
          .that.includes('declareReplayState names another entity than the model is tracked under');
      });
    });
  }

  it('maps a soft delete and a restore to puts that carry the whole row before them', async () => {
    await db.reset('sqlite');
    await db.table('sqlite', 'rp_bin_sqlite', true);
    await db.cover(SqliteBin);
    await SqliteBin.insert(doc('b1', 'ann'));
    await pause();
    const t = new Date();
    await pause();
    await SqliteBin.update({ deleted_at: '2026-12-03T10:00:00.000Z' }).where('id', 'b1');
    await SqliteBin.update({ deleted_at: null }).where('id', 'b1');
    const [removed, restored] = await reader.afterInstant('rp_bin_sqlite', t, { limit: 100 });
    expect([removed?.op, restored?.op]).to.deep.equal(['put', 'put']);
    expect(removed.before).to.deep.include({ ...doc('b1', 'ann'), deleted_at: null });
    expect(restored.before).to.deep.equal(removed.image);
    expect(restored.image).to.deep.include({ deleted_at: null });
  });

  it('keeps one model per entity', () => {
    class Other extends ModelBase {}
    expect(() => declareReplayState(Other, { entity: 'rp_doc_sqlite' })).to.throw(InvalidOperation, 'replay-orm: the entity rp_doc_sqlite is registered for SqliteDoc already; one model per entity');
    expect(() => declareReplayState(Other)).to.throw(InvalidOperation, 'replay-orm: Other has no table (no @Model), so it has no entity to replay');
    expect(() => declareReplayState(SqliteDoc)).to.not.throw();
  });
});

// Its own app: the trails are configuration, and one root test app is live at a time.
describe('a trail that cannot vouch for a state', function () {
  this.timeout(120_000);

  it('has no coverage: a trail that masks the payload, a trail that is not kept in a table', async () => {
    const db = await ReplayDb.open({ config: { audit: { trails: { history: { mask: ['data.after.status'] }, rp_log: { store: 'LogAuditStore' } } } } });
    try {
      await db.reset('sqlite');
      await db.cover(SqliteDoc);
      expect(await new HistoryChangeReader().coveredSince('rp_doc_sqlite')).to.equal(undefined);
      // Tracked in that trail, so a coverage row exists that only `vouches` can turn down.
      registerReplayState(SqliteNote, { trail: 'rp_log' });
      await db.table('sqlite', 'rp_note_sqlite');
      await db.cover(SqliteNote);
      expect(await new HistoryChangeReader().coveredSince('rp_note_sqlite')).to.equal(undefined);
    } finally {
      registerReplayState(SqliteNote);
      await db.close();
    }
  });

  // A check that reads only after-image masks would answer a masked before-image as the state at T.
  it('has no coverage: a trail that masks only the before-image', async () => {
    const db = await ReplayDb.open({ config: { audit: { trails: { history: { mask: ['data.before.status'] } } } } });
    try {
      await db.reset('sqlite');
      await db.cover(SqliteDoc);
      expect(await new HistoryChangeReader().coveredSince('rp_doc_sqlite')).to.equal(undefined);
    } finally {
      await db.close();
    }
  });
});
