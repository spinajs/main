import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { storeContract } from '@spinajs/email-verification/testing';
import { InvalidOperation } from '@spinajs/exceptions';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { DeleteQueryBuilder, InsertQueryBuilder, Orm, SelectQueryBuilder, UpdateQueryBuilder } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { OrmEmailVerificationStore } from '../src/index.js';
import { ENTRIES_TABLE, META_TABLE, SOURCES_TABLE, VERDICTS_TABLE } from '../src/tables.js';
import { bootStore, disposeStore, driver, truncate } from './support.js';

let shared: Awaited<ReturnType<typeof bootStore>> | undefined;

storeContract(
  'OrmEmailVerificationStore',
  async () => {
    shared ??= await bootStore();
    await truncate();
    return shared;
  },
  {
    dispose: async () => {
      await disposeStore();
      shared = undefined;
    },
  },
);

const HOUR = 60 * 60 * 1000;

async function insertDeadGeneration(createdAt: number): Promise<string> {
  const gen = randomUUID();
  await (await driver()).insert().into(ENTRIES_TABLE).values(['a.com', 'b.com'].map((domain) => ({ key: `${gen}|${domain}`, gen, domain, created_at: createdAt })));
  return gen;
}

async function entryCount(gen?: string): Promise<number> {
  const d = await driver();
  const rows = (await (gen ? d.select().from(ENTRIES_TABLE).where({ gen }) : d.select().from(ENTRIES_TABLE))) as unknown[];
  return rows.length;
}

async function generations(): Promise<string[]> {
  const rows = (await (await driver()).select().from(ENTRIES_TABLE)) as { gen: string }[];
  return [...new Set(rows.map((r) => r.gen))].sort();
}

async function loadedDomains(store: OrmEmailVerificationStore): Promise<string[]> {
  return (await store.loadLists()).map((e) => e.domain).sort();
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => expect.fail('expected the write to fail'),
    (err: unknown) => err,
  );
}

const SIMULATED = 'simulated connection loss';
const isSourceUpdate = (b: unknown) => b instanceof UpdateQueryBuilder && b.Table === SOURCES_TABLE;
const isSourceInsert = (b: unknown) => b instanceof InsertQueryBuilder && b.Table === SOURCES_TABLE;
const isEntryInsert = (b: unknown) => b instanceof InsertQueryBuilder && b.Table === ENTRIES_TABLE;
const isEntryDelete = (b: unknown) => b instanceof DeleteQueryBuilder && b.Table === ENTRIES_TABLE;
const isSourceDelete = (b: unknown) => b instanceof DeleteQueryBuilder && b.Table === SOURCES_TABLE;

let warned: OrmEmailVerificationStore | undefined;

/** Replaces the store logger's warn with a recorder; returns the recorded messages. */
function recordWarns(store: OrmEmailVerificationStore): string[] {
  warned = store;
  const messages: string[] = [];
  (store['Log'] as unknown as { warn: (err: Error, message: string) => void }).warn = (_err, message) => void messages.push(message);
  return messages;
}

function restoreWarns(): void {
  if (warned) delete (warned['Log'] as unknown as { warn?: unknown }).warn;
  warned = undefined;
}

/** The `nth` statement matching `match` throws; with `runFirst` it reaches the database before the client sees the error. */
function failStatement(d: OrmDriver, match: (builder: unknown) => boolean, { runFirst, nth = 1 }: { runFirst: boolean; nth?: number }): void {
  const execute = d.execute.bind(d);
  let seen = 0;
  d.execute = async (builder) => {
    if (match(builder) && ++seen === nth) {
      if (runFirst) await execute(builder);
      throw new Error(SIMULATED);
    }
    const result: unknown = await execute(builder);
    return result;
  };
}

/** Every source row read from the `fromNth` one on fails with its own error. */
function failSourceReads(d: OrmDriver, fromNth: number): void {
  const execute = d.execute.bind(d);
  let seen = 0;
  d.execute = async (builder) => {
    if (builder instanceof SelectQueryBuilder && builder.Table === SOURCES_TABLE && ++seen >= fromNth) throw new Error('re-read failed');
    const result: unknown = await execute(builder);
    return result;
  };
}

function restoreExecute(d: OrmDriver): void {
  delete (d as Partial<OrmDriver>).execute;
}

function expiredVerdict(domain: string) {
  return { key: `dns:${domain}`, result: 'unknown', reason: null, source: null, checked_at: 1, expires_at: Date.now() - 1000 };
}

describe('OrmEmailVerificationStore extras', () => {
  after(disposeStore);

  it('cleanupExpired deletes expired verdicts only', async () => {
    const store = await bootStore();
    await (await driver()).insert().into(VERDICTS_TABLE).values(expiredVerdict('old.com'));
    await store.setVerdict('dns', 'new.com', { result: 'unknown', checkedAt: 1 }, 600);
    expect(await store.cleanupExpired()).to.eq(1);
    const keys = ((await (await driver()).select().from(VERDICTS_TABLE)) as { key: string }[]).map((r) => r.key);
    expect(keys).to.deep.eq(['dns:new.com']);
  });

  it('cleanupExpired deletes more expired verdicts than one batch holds', async () => {
    const store = await bootStore();
    const d = await driver();
    const expired = Array.from({ length: 1201 }, (_, i) => expiredVerdict(`d${i}.com`));
    for (let i = 0; i < expired.length; i += 100) await d.insert().into(VERDICTS_TABLE).values(expired.slice(i, i + 100));
    expect(await store.cleanupExpired()).to.eq(1201);
    expect(await d.select().from(VERDICTS_TABLE)).to.have.length(0);
  });

  it('cleanupExpired keeps live generations older than the grace period and reclaims dead ones', async () => {
    const store = await bootStore();
    await store.upsertEntries([
      { domain: 'live.com', kind: 'block', source: 'admin' },
      { domain: 'feed.com', kind: 'block', source: 'feed' },
    ]);
    await (await driver()).update().in(ENTRIES_TABLE).update({ created_at: Date.now() - 2 * HOUR }).where('key', '!=', '');
    const dead = [await insertDeadGeneration(Date.now() - 2 * HOUR), await insertDeadGeneration(Date.now() - 3 * HOUR)];
    const inFlight = await insertDeadGeneration(Date.now());
    expect(await store.cleanupExpired()).to.eq(4);
    for (const gen of dead) expect(await entryCount(gen)).to.eq(0);
    expect(await entryCount(inFlight)).to.eq(2);
    expect(await loadedDomains(store)).to.deep.eq(['feed.com', 'live.com']);
  });

  it('indexes entries by generation and age for the dead-generation sweep', async () => {
    await bootStore();
    const indexes = (await (await driver()).select().from('sqlite_master').where({ type: 'index', tbl_name: ENTRIES_TABLE })) as { sql: string | null }[];
    expect(indexes.some((i) => /\(\W*gen\W*,\W*created_at\W*\)/.test(i.sql ?? ''))).to.eq(true);
  });

  it('skips a cleanup tick while the previous cleanup still runs', async () => {
    const store = await bootStore();
    let runs = 0;
    let release: () => void = () => undefined;
    store.cleanupExpired = async () => {
      runs++;
      await new Promise<void>((resolve) => (release = resolve));
      return 0;
    };
    const first = store['runCleanup']();
    await store['runCleanup']();
    release();
    await first;
    const second = store['runCleanup']();
    release();
    await second;
    expect(runs).to.eq(2);
  });

  it('concurrent upsertEntries on one source leave only the rows of the last generation', async () => {
    const store = await bootStore();
    await Promise.all(['a.com', 'b.com', 'c.com'].map((domain) => store.upsertEntries([{ domain, kind: 'block', source: 'admin' }])));
    expect(await entryCount()).to.eq(3);
  });

  it('concurrent first setVerdict calls of one key both resolve', async () => {
    const store = await bootStore();
    await Promise.all([store.setVerdict('dns', 'x.com', { result: 'allow', checkedAt: 1 }, 600), store.setVerdict('dns', 'x.com', { result: 'refuse', checkedAt: 2 }, 600)]);
    expect((await store.getVerdict('dns', 'x.com'))?.result).to.be.oneOf(['allow', 'refuse']);
  });

  it('concurrent first setMeta calls of one key both resolve', async () => {
    const store = await bootStore();
    await Promise.all([store.setMeta('k', 'one'), store.setMeta('k', 'two')]);
    expect(await store.getMeta('k')).to.be.oneOf(['one', 'two']);
  });

  it('uses the Orm of the container it is resolved from', async () => {
    const store = await bootStore();
    const scope = DI.child({ isolateSingletons: true });
    try {
      const { orm } = await migrateTestDatabase(scope);
      const scoped = await scope.resolve(OrmEmailVerificationStore);
      await scoped.setMeta('k', 'scoped');
      expect(await store.getMeta('k')).to.eq(null);
      expect(await orm.Connections.get('email-verification-connection')!.select().from(META_TABLE).where({ key: 'k' })).to.have.length(1);
    } finally {
      await scope.dispose();
    }
  });

  it('resolves without its connection, and names it at the first query', async () => {
    const store = await bootStore('missing');
    const err = await rejection(store.getMeta('k'));
    expect(err).to.be.instanceOf(InvalidOperation);
    expect((err as InvalidOperation).message).to.contain('email-verification-connection');
  });

  it('keeps its tables on the connection that db.Aliases names', async () => {
    const store = await bootStore();
    await store.setMeta('k', 'v');
    const { Connections } = await DI.resolve(Orm);
    const tablesOn = async (name: string) => (await Connections.get(name)!.select().from('sqlite_master').where({ type: 'table', name: META_TABLE })) as unknown[];
    expect(await Connections.get('verification')!.select().from(META_TABLE).where({ key: 'k' })).to.have.length(1);
    expect(await tablesOn('sqlite')).to.have.length(0);
  });
});

describe('OrmEmailVerificationStore write failures', () => {
  after(disposeStore);
  afterEach(async () => {
    restoreExecute(await driver());
    restoreWarns();
  });

  async function storeWith(domains: string[]): Promise<{ store: OrmEmailVerificationStore; oldGen: string }> {
    const store = await bootStore();
    await store.replaceSource('feed', 'block', domains);
    const [oldGen] = await generations();
    return { store, oldGen };
  }

  it('reports a write whose compare-and-set landed before the error as successful', async () => {
    const { store, oldGen } = await storeWith(['old.com']);
    const version = await store.listVersion();
    failStatement(await driver(), isSourceUpdate, { runFirst: true });
    await store.replaceSource('feed', 'block', ['new.com']);
    expect(await store.listVersion()).to.not.eq(version);
    expect(await loadedDomains(store)).to.deep.eq(['new.com']);
    expect(await entryCount(oldGen)).to.eq(0);
  });

  it('reports a first write whose source insert landed before the error as successful', async () => {
    const store = await bootStore();
    failStatement(await driver(), isSourceInsert, { runFirst: true });
    await store.replaceSource('feed', 'block', ['new.com']);
    expect(await store.listVersion()).to.not.eq('0');
    expect(await loadedDomains(store)).to.deep.eq(['new.com']);
  });

  it('drops the new generation when a chunk insert fails, and keeps the old set', async () => {
    const { store, oldGen } = await storeWith(['old.com']);
    failStatement(await driver(), isEntryInsert, { runFirst: true, nth: 2 });
    const err = await rejection(store.replaceSource('feed', 'block', Array.from({ length: 450 }, (_, i) => `d${i}.com`)));
    expect(err).to.have.property('message', SIMULATED);
    expect(await generations()).to.deep.eq([oldGen]);
    expect(await loadedDomains(store)).to.deep.eq(['old.com']);
  });

  it('leaves a generation whose compare-and-set failed to the sweep', async () => {
    const { store, oldGen } = await storeWith(['old.com']);
    const d = await driver();
    failStatement(d, isSourceUpdate, { runFirst: false });
    expect(await rejection(store.replaceSource('feed', 'block', ['new.com']))).to.have.property('message', SIMULATED);
    restoreExecute(d);
    const orphan = (await generations()).filter((g) => g !== oldGen);
    expect(orphan).to.have.length(1);
    expect(await loadedDomains(store)).to.deep.eq(['old.com']);

    expect(await store.cleanupExpired()).to.eq(0);
    expect(await entryCount(orphan[0])).to.eq(1);

    await d.update().in(ENTRIES_TABLE).update({ created_at: Date.now() - 2 * HOUR }).where('key', '!=', '');
    expect(await store.cleanupExpired()).to.eq(1);
    expect(await generations()).to.deep.eq([oldGen]);
    expect(await loadedDomains(store)).to.deep.eq(['old.com']);
  });

  it('a failed delete of the old generation does not fail the write, and is logged once', async () => {
    const { store, oldGen } = await storeWith(['old.com']);
    const version = await store.listVersion();
    const warns = recordWarns(store);
    failStatement(await driver(), isEntryDelete, { runFirst: false });
    await store.replaceSource('feed', 'block', ['new.com']);
    expect(await store.listVersion()).to.not.eq(version);
    expect(await loadedDomains(store)).to.deep.eq(['new.com']);
    expect(await entryCount(oldGen)).to.eq(1);
    expect(warns).to.have.length(1);
    expect(warns[0]).to.contain('old email domain list generation');
  });

  it('logs once and rethrows when the unfinished generation of a failed chunk insert cannot be dropped', async () => {
    const { store, oldGen } = await storeWith(['old.com']);
    const warns = recordWarns(store);
    const d = await driver();
    failStatement(d, isEntryDelete, { runFirst: false });
    failStatement(d, isEntryInsert, { runFirst: true, nth: 2 });
    const err = await rejection(store.replaceSource('feed', 'block', Array.from({ length: 450 }, (_, i) => `d${i}.com`)));
    expect(err).to.have.property('message', SIMULATED);
    expect(warns).to.have.length(1);
    expect(warns[0]).to.contain('unfinished email domain list generation');
    expect(await loadedDomains(store)).to.deep.eq(['old.com']);
    expect(await generations()).to.have.length(2);
    expect(await generations()).to.include(oldGen);
  });

  it('logs once when the generation of a lost race cannot be dropped, and the retry succeeds', async () => {
    const { store } = await storeWith(['old.com']);
    const warns = recordWarns(store);
    const d = await driver();
    const execute = d.execute.bind(d);
    let raced = false;
    d.execute = async (builder) => {
      if (!raced && isSourceUpdate(builder)) {
        raced = true;
        await d.update().in(SOURCES_TABLE).update({ gen: randomUUID() }).where({ key: 'block|feed' });
      }
      const result: unknown = await execute(builder);
      return result;
    };
    failStatement(d, isEntryDelete, { runFirst: false });
    await store.replaceSource('feed', 'block', ['new.com']);
    expect(raced).to.eq(true);
    expect(await loadedDomains(store)).to.deep.eq(['new.com']);
    expect(warns).to.have.length(1);
    expect(warns[0]).to.contain('unused email domain list generation');
  });

  it('gives up after five lost races, names the list, and drops the entries of each', async () => {
    const { store, oldGen } = await storeWith(['old.com']);
    const d = await driver();
    const execute = d.execute.bind(d);
    let races = 0;
    let moving = false;
    d.execute = async (builder) => {
      if (!moving && isSourceUpdate(builder)) {
        races++;
        moving = true;
        await d.update().in(SOURCES_TABLE).update({ gen: randomUUID() }).where({ key: 'block|feed' });
        moving = false;
      }
      const result: unknown = await execute(builder);
      return result;
    };
    const err = await rejection(store.replaceSource('feed', 'block', ['new.com']));
    expect(err).to.be.instanceOf(InvalidOperation);
    expect((err as InvalidOperation).message).to.eq('email domain list block#feed kept changing during 5 writes');
    expect(races).to.eq(5);
    expect(await generations()).to.deep.eq([oldGen]);
  });

  it('reports an emptied source whose pointer delete landed before the error as successful', async () => {
    const { store, oldGen } = await storeWith(['old.com']);
    const version = await store.listVersion();
    failStatement(await driver(), isSourceDelete, { runFirst: true });
    await store.replaceSource('feed', 'block', []);
    expect(await store.listVersion()).to.not.eq(version);
    expect(await loadedDomains(store)).to.deep.eq([]);
    expect(await entryCount(oldGen)).to.eq(0);
  });

  it('rethrows a pointer delete error that did not land, and keeps the old set', async () => {
    const { store } = await storeWith(['old.com']);
    const version = await store.listVersion();
    failStatement(await driver(), isSourceDelete, { runFirst: false });
    expect(await rejection(store.replaceSource('feed', 'block', []))).to.have.property('message', SIMULATED);
    expect(await store.listVersion()).to.eq(version);
    expect(await loadedDomains(store)).to.deep.eq(['old.com']);
  });

  it('rethrows the pointer delete error when the re-read after it fails too', async () => {
    const { store } = await storeWith(['old.com']);
    const d = await driver();
    failStatement(d, isSourceDelete, { runFirst: false });
    failSourceReads(d, 2);
    expect(await rejection(store.replaceSource('feed', 'block', []))).to.have.property('message', SIMULATED);
  });

  it('rethrows the source insert error when the re-read after it fails too', async () => {
    const store = await bootStore();
    const d = await driver();
    failStatement(d, isSourceInsert, { runFirst: false });
    failSourceReads(d, 2);
    expect(await rejection(store.replaceSource('feed', 'block', ['new.com']))).to.have.property('message', SIMULATED);
  });
});
