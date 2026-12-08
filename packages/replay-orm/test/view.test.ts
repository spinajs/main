import 'mocha';
import { expect } from 'chai';
import { Exception, NotSupported } from '@spinajs/exceptions';
import { historyOf } from '@spinajs/orm-history';
import { ReplayBudgetExceeded, coverageGap } from '@spinajs/replay';
import type { ChangePage, KeyState, ReplayBudget, ReplayChange, RowImage } from '@spinajs/replay';

import { HistoryChangeReader } from '../src/index.js';

// The reasons @spinajs/replay writes are its own: a test asks coverageGap for one or checks only that a gap is there.
import { HistoryStateView } from '../src/view.js';
import { DIALECTS, DOCS, PgliteDoc, ReplayDb, SqliteDoc, SqliteNote, WINDOW, doc, entityOf, failure, pause, world } from './support/db.js';

const BUDGET: ReplayBudget = { maxChanges: 50_000, maxKeys: 5_000 };

/** Each state as the tests compare it: where it came from and its row, or the reason of its gap. */
function shown(states: ReadonlyMap<string, KeyState>): Record<string, unknown> {
  return Object.fromEntries([...states].map(([key, s]) => [key, s.known ? { origin: s.origin, row: s.value ?? null } : { gap: s.reason }]));
}

/** Writes before the reader looks up the keys' heads, `times` times: a write that lands while the replay reads. */
class RacingReader extends HistoryChangeReader {
  constructor(
    private readonly write: () => Promise<void>,
    private times: number,
  ) {
    super();
  }

  override async latest(entity: string, keys: readonly string[], at?: Date): Promise<ReadonlyMap<string, ReplayChange>> {
    if (at === undefined && this.times > 0) {
      this.times--;
      await this.write();
    }
    return super.latest(entity, keys, at);
  }
}

/**
 * Writes as its second scan pass begins and hides the first new change of `key` from that pass: a transaction still
 * open when the page that holds its `seq` is read, while a later change of the key is seen.
 */
class StraddlingReader extends HistoryChangeReader {
  private passes = 0;

  constructor(
    private readonly key: string,
    private readonly write: () => Promise<void>,
  ) {
    super();
  }

  override async afterInstant(entity: string, at: Date, page: ChangePage): Promise<readonly ReplayChange[]> {
    if (page.after === undefined && ++this.passes === 2) await this.write();
    const changes = await super.afterInstant(entity, at, page);
    const first = changes.findIndex((c) => c.key === this.key);
    return this.passes === 2 ? changes.filter((_, i) => i !== first) : changes;
  }
}

// What tenancy-orm answers a read without a model on a tenant table with; replay-orm knows the class by its name only.
class TenantRequired extends Exception {}

/** Counts the current-row statements, the first a read of an entity already scanned sends. */
class CountingReader extends HistoryChangeReader {
  reads = 0;

  override current(entity: string, keys: readonly string[]): Promise<ReadonlyMap<string, RowImage>> {
    this.reads++;
    return super.current(entity, keys);
  }

  override currentWhere(entity: string, where: RowImage, limit: number): Promise<ReadonlyMap<string, RowImage>> {
    this.reads++;
    return super.currentWhere(entity, where, limit);
  }
}

/** Holds an entity's first read after its coverage, until the gate the test set for it opens. */
class GatedReader extends HistoryChangeReader {
  readonly gates = new Map<string, () => Promise<unknown>>();

  override async coveredSince(entity: string): Promise<Date | undefined> {
    const since = await super.coveredSince(entity);
    await this.gates.get(entity)?.();
    return since;
  }
}

describe('HistoryStateView', function () {
  this.timeout(120_000);
  let db: ReplayDb;
  let t: Date;
  const view = (at: Date, reader = new HistoryChangeReader(), budget = BUDGET, window = WINDOW): HistoryStateView => new HistoryStateView(reader, at, window, budget, new AbortController().signal);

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

      beforeEach(async () => {
        await db.reset(dialect);
        await db.cover(model);
        t = await world(model);
      });

      it('rebuilds each key at T from its current row and the changes after T', async () => {
        expect(shown(await view(t).keys(entity, ['k5', 'k1', 'k2', 'k3', 'k4', 'k1']))).to.deep.equal({
          k1: { origin: 'history', row: doc('k1', 'ann') },
          k2: { origin: 'history', row: null },
          k3: { origin: 'history', row: doc('k3', 'ann') },
          k4: { origin: 'current', row: null },
          k5: { origin: 'current', row: doc('k5', 'bob') },
        });
      });

      describe('a gap is never a known state (P2)', () => {
        it('before the coverage of the entity', async () => {
          const since = await new HistoryChangeReader().coveredSince(entity);
          if (since === undefined) throw new Error('no coverage recorded');
          expect(shown(await view(since).keys(entity, ['k5']))).to.deep.equal({ k5: { gap: coverageGap(since, entity, since, WINDOW) } });
        });

        it('for a change inside the window', async () => {
          const before = new Date();
          await model.update({ status: 'near' }).where('id', 'k5');
          const states = await view(before, new HistoryChangeReader(), BUDGET, { beforeMs: WINDOW.beforeMs, afterMs: 60_000 }).keys(entity, ['k5']);
          expect(shown(states).k5).to.have.property('gap').that.is.a('string');
        });

        it('for a write past the ORM', async () => {
          await db.driver(dialect).update().in(entity).update({ status: 'edited' }).where('id', 'k5');
          expect(shown(await view(t).keys(entity, ['k5'])).k5).to.have.property('gap').that.is.a('string');
        });

        it('for a forgotten row', async () => {
          await historyOf(model).forget('k1');
          expect(shown(await view(t).keys(entity, ['k1'])).k1)
            .to.have.property('gap')
            .that.matches(new RegExp(`^${entity} k1 is forgotten: change seq \\d+ is redacted$`));
        });

        // k7 was ann's at T and is bob's now, so only its redacted change can make it a candidate.
        it('for a forgotten row a select would have matched', async () => {
          await historyOf(model).forget('k7');
          const { rows, gaps } = await view(t).select(entity, { owner: 'ann' });
          expect(rows.map((r) => r.id)).to.deep.equal(['k1', 'k3']);
          expect(gaps.map((g) => g.key)).to.deep.equal(['k7']);
        });

        it('for the whole entity when its rows cannot be read here, or its coverage is lost while it reads', async () => {
          for (const refusal of [new NotSupported('not filtered by tenant yet'), new TenantRequired('needs a tenant scope')]) {
            const reader = Object.assign(new HistoryChangeReader(), { current: (): Promise<ReadonlyMap<string, RowImage>> => Promise.reject(refusal) });
            expect(shown(await view(t, reader).keys(entity, ['k5']))).to.deep.equal({ k5: { gap: `the current ${entity} rows cannot be read: ${refusal.message}` } });
          }
          const lost = new Date();
          let reads = 0;
          const pruned = new HistoryChangeReader();
          const covered = pruned.coveredSince.bind(pruned);
          pruned.coveredSince = (e: string): Promise<Date | undefined> => (++reads > 1 ? Promise.resolve(lost) : covered(e));
          expect(await view(t, pruned).select(entity, { owner: 'zed' })).to.deep.equal({ rows: [], gaps: [{ input: entity, reason: coverageGap(t, entity, lost, WINDOW) }] });
        });

        it('for the whole entity when its history cannot be read here', async () => {
          for (const refusal of [new NotSupported('a history read spans every tenant'), new TenantRequired('needs a tenant scope')]) {
            const reader = Object.assign(new HistoryChangeReader(), { afterInstant: (): Promise<never> => Promise.reject(refusal) });
            const reason = `the ${entity} history cannot be read: ${refusal.message}`;
            expect(shown(await view(t, reader).keys(entity, ['k5']))).to.deep.equal({ k5: { gap: reason } });
            expect(await view(t, reader).select(entity, { owner: 'zed' })).to.deep.equal({ rows: [], gaps: [{ input: entity, reason }] });
          }
        });
      });

      describe('reads beside writes (P7)', () => {
        it('undoes a write the scan missed, from the history the second read finds', async () => {
          const reader = new RacingReader(async () => {
            await model.update({ status: 'late' }).where('id', 'k5');
          }, 1);
          expect(shown(await view(t, reader).keys(entity, ['k5']))).to.deep.equal({ k5: { origin: 'history', row: doc('k5', 'bob') } });
        });

        it('is a gap for a key that keeps changing while the replay reads', async () => {
          let n = 0;
          const reader = new RacingReader(async () => {
            await model.update({ status: `w${n++}` }).where('id', 'k5');
          }, Infinity);
          expect(shown(await view(t, reader).keys(entity, ['k5']))).to.deep.equal({ k5: { gap: `${entity} k5 changed during the replay` } });
        });

        // k9 has no event before T, so nothing but a second pass can show that a change is missing.
        it('reads again when a pass shows a later change of a key and may have skipped an earlier one', async () => {
          await db.driver(dialect).insert().into(entity).values(doc('k9', 'ann'));
          const reader = new StraddlingReader('k9', async () => {
            await model.update({ status: 'first' }).where('id', 'k9');
            await model.update({ status: 'second' }).where('id', 'k9');
          });
          expect(shown(await view(t, reader).keys(entity, ['k9']))).to.deep.equal({ k9: { origin: 'history', row: doc('k9', 'ann') } });
        });

        // The world is 4 changes after T, so one scan fits a budget of 7 and two scans do not.
        it('reads one entity one call at a time, so two first reads started together scan it once', async () => {
          const shared = view(t, new HistoryChangeReader(), { maxChanges: 7, maxKeys: 5_000 });
          const [k1, k5] = await Promise.all([shared.keys(entity, ['k1']), shared.keys(entity, ['k5'])]);
          expect(shown(k1)).to.deep.equal({ k1: { origin: 'history', row: doc('k1', 'ann') } });
          expect(shown(k5)).to.deep.equal({ k5: { origin: 'current', row: doc('k5', 'bob') } });
        });
      });

      it('selects the rows that matched at T, those changed or removed since too, and names the gaps', async () => {
        expect(await view(t).select(entity, { owner: 'ann' })).to.deep.equal({ rows: [doc('k1', 'ann'), doc('k3', 'ann'), doc('k7', 'ann')], gaps: [] });
        await db.driver(dialect).update().in(entity).update({ status: 'edited' }).where('id', 'k1');
        const { rows, gaps } = await view(t).select(entity, { owner: 'ann' });
        expect(rows.map((r) => r.id)).to.deep.equal(['k3', 'k7']);
        expect(gaps.map((g) => `${g.input} ${g.key}`)).to.deep.equal([`${entity} k1`]);
      });
    });
  }

  describe('budget', () => {
    beforeEach(async () => {
      await db.reset('sqlite');
      await db.table('sqlite', 'rp_note_sqlite');
      await db.cover(SqliteDoc, SqliteNote);
      t = await world(SqliteDoc);
    });

    it('stops past maxChanges and past maxKeys', async () => {
      expect(await failure(view(t, new HistoryChangeReader(), { maxChanges: 3, maxKeys: 5_000 }).keys('rp_doc_sqlite', ['k1'])))
        .to.be.instanceOf(ReplayBudgetExceeded)
        .and.deep.include({ limit: 'maxChanges', count: 4 });
      expect(await failure(view(t, new HistoryChangeReader(), { maxChanges: 50_000, maxKeys: 2 }).keys('rp_doc_sqlite', ['k1', 'k2', 'k3'])))
        .to.be.instanceOf(ReplayBudgetExceeded)
        .and.deep.include({ limit: 'maxKeys', count: 3 });
    });

    it('holds one budget over every entity the view reads', async () => {
      await SqliteNote.insert([doc('n1', 'ann'), doc('n2', 'bob')]);
      await pause();
      const shared = view(t, new HistoryChangeReader(), { maxChanges: 5, maxKeys: 5_000 });
      await shared.keys('rp_doc_sqlite', ['k1']);
      expect(await failure(shared.keys('rp_note_sqlite', ['n1'])))
        .to.be.instanceOf(ReplayBudgetExceeded)
        .and.deep.include({ limit: 'maxChanges', count: 6 });
    });

    // Two first reads load together and spend 3 of 2; a third entity loaded after them has less than nothing left.
    it('stops a load that starts past the budget at the budget, not with a negative limit', async () => {
      await db.reset('pglite');
      await db.cover(PgliteDoc);
      const at = new Date();
      await pause();
      await SqliteDoc.update({ status: 'final' }).where('id', 'k5');
      await SqliteNote.insert([doc('n1', 'ann'), doc('n2', 'bob')]);
      await pause();
      const reader = new GatedReader();
      let arrived = 0;
      let release = (): void => undefined;
      const together = new Promise<void>((resolve) => (release = resolve));
      const meet = (): Promise<void> => {
        if (++arrived === 2) release();
        return together;
      };
      reader.gates.set('rp_doc_sqlite', meet).set('rp_note_sqlite', meet);
      const shared = view(at, reader, { maxChanges: 2, maxKeys: 5_000 });
      const first = [failure(shared.keys('rp_doc_sqlite', ['k1'])), failure(shared.keys('rp_note_sqlite', ['n1']))];
      reader.gates.set('rp_doc_pglite', () => Promise.all(first));
      expect(await failure(shared.keys('rp_doc_pglite', ['k1']))).to.be.instanceOf(ReplayBudgetExceeded);
    });
  });

  // The service aborts the view's signal when a replay ends, a successful one too.
  describe('signal', () => {
    beforeEach(async () => {
      await db.reset('sqlite');
      await db.cover(SqliteDoc);
      t = await world(SqliteDoc);
    });

    it('reads nothing once its signal aborted, also for reads queued together, and rejects with its reason', async () => {
      const ended = new AbortController();
      const reason = new Error('the replay has ended');
      const counted = new CountingReader();
      const aborted = new HistoryStateView(counted, t, WINDOW, BUDGET, ended.signal);
      await aborted.keys('rp_doc_sqlite', ['k1']);
      const reads = counted.reads;
      ended.abort(reason);
      const [keys, rows] = await Promise.all([failure(aborted.keys('rp_doc_sqlite', ['k5'])), failure(aborted.select('rp_doc_sqlite', { owner: 'ann' }))]);
      expect(keys).to.equal(reason);
      expect(rows).to.equal(reason);
      expect(counted.reads).to.equal(reads);
    });
  });
});
