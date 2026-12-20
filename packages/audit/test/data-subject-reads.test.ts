import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { AsyncLocalStorage } from 'node:async_hooks';
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { AuditConfigError, AuditNotSupported, AuditReader, AuditStore, aboutUnavailable, audit, auditHash, isErasureRecord, trailConfig } from '../src/index.js';
import type { AuditFilter, AuditInput, AuditPage, StoredAuditEvent, TrailConfig } from '../src/index.js';
import { MemoryAuditReader, MemoryAuditStore } from '../src/testing.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] };
const SECRET = 'data-subject-reads-test-secret-of-32-characters';

// A reader written before data subjects existed: it inherits the refusing defaults.
class BareReader extends AuditReader {
  list(_trail: TrailConfig, _filter: AuditFilter): Promise<readonly StoredAuditEvent[]> {
    return Promise.resolve([]);
  }
  redact(): Promise<number> {
    return Promise.resolve(0);
  }
  prune(): Promise<number> {
    return Promise.resolve(0);
  }
}

class BareStore extends MemoryAuditStore {
  override reader(): Promise<AuditReader | undefined> {
    return Promise.resolve(new BareReader());
  }
}

// Remembers the connection each read was asked for; the memory store keeps no connections.
class SourceReader extends MemoryAuditReader {
  static readonly sources: (string | undefined)[] = [];
  override list(trail: TrailConfig, filter: AuditFilter): Promise<readonly StoredAuditEvent[]> {
    SourceReader.sources.push(filter.source);
    return super.list(trail, filter);
  }
}

class SourceStore extends MemoryAuditStore {
  override reader(): Promise<AuditReader | undefined> {
    return Promise.resolve(new SourceReader());
  }
}

// A reader written before AuditFilter.dataSubject existed: it returns the trail's events unfiltered.
class UnfilteredReader extends MemoryAuditReader {
  override list(trail: TrailConfig): Promise<readonly StoredAuditEvent[]> {
    return Promise.resolve(MemoryAuditStore.events(trail.name));
  }
}

class UnfilteredStore extends MemoryAuditStore {
  override reader(): Promise<AuditReader | undefined> {
    return Promise.resolve(new UnfilteredReader());
  }
}

// Implements only list, and counts the reads: it walks with the default listEach.
class ListOnlyReader extends AuditReader {
  static reads = 0;
  private readonly memory = new MemoryAuditReader();
  list(trail: TrailConfig, filter: AuditFilter): Promise<readonly StoredAuditEvent[]> {
    ListOnlyReader.reads += 1;
    return this.memory.list(trail, filter);
  }
  redact(): Promise<number> {
    return Promise.resolve(0);
  }
  prune(): Promise<number> {
    return Promise.resolve(0);
  }
}

class ListOnlyStore extends MemoryAuditStore {
  override reader(): Promise<AuditReader | undefined> {
    return Promise.resolve(new ListOnlyReader());
  }
}

// A reader written before AuditFilter.beforeSeq: it filters by data subject and ignores the bound.
class IgnoresBeforeSeq extends MemoryAuditReader {
  override list(trail: TrailConfig, filter: AuditFilter): Promise<readonly StoredAuditEvent[]> {
    return super.list(trail, { ...filter, beforeSeq: undefined });
  }
}

class NoBeforeSeqStore extends MemoryAuditStore {
  override reader(): Promise<AuditReader | undefined> {
    return Promise.resolve(new IgnoresBeforeSeq());
  }
}

// Fails for a reason of its own, as a store does whose reader cannot be built.
class BrokenStore extends MemoryAuditStore {
  override reader(): Promise<AuditReader | undefined> {
    return Promise.reject(new Error('the reader cannot be built'));
  }
}

const pagesOf = async (walk: AsyncGenerator<AuditPage>): Promise<AuditPage[]> => {
  const pages: AuditPage[] = [];
  for await (const page of walk) pages.push(page);
  return pages;
};

const TRAILS = {
  sourced: { store: 'SourceStore' },
  unfiltered: { store: 'UnfilteredStore' },
  listonly: { store: 'ListOnlyStore' },
  default: { store: 'MemoryAuditStore' },
  bare: { store: 'BareStore' },
  masked: { store: 'MemoryAuditStore', mask: ['dataSubject'] },
  omitted: { store: 'MemoryAuditStore', omit: ['dataSubject'] },
  hashed: { store: 'MemoryAuditStore', hash: ['dataSubject'] },
  beforeseq: { store: 'MemoryAuditStore', hash: ['dataSubject'] },
  nobefore: { store: 'NoBeforeSeqStore' },
  noreader: { store: 'LogAuditStore' },
  nostore: { store: 'MissingStore' },
  broken: { store: 'BrokenStore' },
};

const order = (id: string, dataSubject?: string): AuditInput => ({ kind: 'data', action: 'update', subject: { type: 'orders', id }, dataSubject, data: { after: { Note: `n${id}` } } });

const inTenant = (tenant: string, fn: () => Promise<void>): Promise<void> => (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>).run({ Tenant: { kind: 'tenant', tenant: { id: tenant } } }, fn);

describe('audit().trail data subjects', function () {
  this.timeout(15000);
  let app: TestApp | undefined;

  const boot = async (hashKey?: string): Promise<void> => {
    app = await createTestApp({
      config: { logger: SILENT, audit: { trails: TRAILS, ...(hashKey === undefined ? {} : { hashKey: { secret: hashKey } }) } },
      register: (container) => {
        container.register(BareStore).as(AuditStore);
        container.register(SourceStore).as(AuditStore);
        container.register(UnfilteredStore).as(AuditStore);
        container.register(ListOnlyStore).as(AuditStore);
        container.register(NoBeforeSeqStore).as(AuditStore);
        container.register(BrokenStore).as(AuditStore);
      },
    });
  };

  const record = (inputs: readonly AuditInput[], trail?: string): Promise<void> => audit().record(inputs, { mode: 'confirmed', trail });
  const erasures = (trail = 'default'): readonly StoredAuditEvent[] => MemoryAuditStore.events(trail).filter(isErasureRecord);

  beforeEach(() => {
    MemoryAuditStore.reset();
    ListOnlyReader.reads = 0;
  });

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  it('reads the events about one person, in seq order, honouring limit', async () => {
    await boot();
    await record([order('1', 'users:42'), order('2', 'users:7'), order('3', 'users:42'), order('4', 'users:42')]);
    const trail = audit().trail();
    expect((await trail.about('users:42')).map((e) => e.subject?.id)).to.deep.eq(['1', '3', '4']);
    expect((await trail.about('users:42', { limit: 2 })).map((e) => e.seq)).to.deep.eq([1, 3]);
    expect((await trail.about('users:42', { order: 'desc', limit: 1 })).map((e) => e.seq)).to.deep.eq([4]);
    expect(await trail.about('users:1')).to.deep.eq([]);
  });

  it('reads the events about one person on the connection it is asked for', async () => {
    await boot();
    SourceReader.sources.length = 0;
    await record([order('1', 'users:42')], 'sourced');
    const trail = audit().trail('sourced');
    expect((await trail.about('users:42', {}, 'orders')).map((e) => e.subject?.id)).to.deep.eq(['1']);
    await trail.about('users:42', { source: 'ignored' }, 'orders');
    await trail.about('users:42', { source: 'archive' });
    await trail.about('users:42');
    expect(SourceReader.sources).to.deep.eq(['orders', 'orders', 'archive', undefined]);
  });

  it('forgets a person: blanks their events and records one erasure record', async () => {
    await boot();
    await record([order('1', 'users:42'), order('2', 'users:7'), order('3', 'users:42')]);
    expect(await audit().trail().forgetDataSubject('users:42')).to.eq(2);
    expect(MemoryAuditStore.events().map((e) => [e.subject?.id, e.redacted, e.data])).to.deep.eq([
      ['1', true, {}],
      ['2', false, { after: { Note: 'n2' } }],
      ['3', true, {}],
      ['users:42', false, { redacted: 2 }],
    ]);
    expect(erasures().map((e) => [e.subject, e.dataSubject])).to.deep.eq([[{ type: 'data_subject', id: 'users:42' }, 'users:42']]);
  });

  it('forgets a person again: blanks nothing, keeps the first record and records again', async () => {
    await boot();
    await record([order('1', 'users:42')]);
    const trail = audit().trail();
    await trail.forgetDataSubject('users:42');
    expect(await trail.forgetDataSubject('users:42')).to.eq(0);
    expect(erasures().map((e) => [e.redacted, e.data])).to.deep.eq([
      [false, { redacted: 1 }],
      [false, { redacted: 0 }],
    ]);
  });

  it('refuses to forget a person on a reader that cannot redact by data subject', async () => {
    await boot();
    await expect(audit().trail('bare').forgetDataSubject('users:42')).to.be.rejectedWith(AuditNotSupported, 'BareReader');
    await expect(audit().trail('bare').forgetSubjects('orders', ['1'])).to.be.rejectedWith(AuditNotSupported, 'BareReader');
    expect(erasures('bare')).to.deep.eq([]);
  });

  it('forgets many subjects of one type and records one erasure record per subject that had events', async () => {
    await boot();
    await record([order('1'), order('1'), order('3'), order('4'), { kind: 'data', action: 'update', subject: { type: 'invoices', id: '2' }, data: { n: 1 } }]);
    expect(await audit().trail().forgetSubjects('orders', ['1', '2', '3'])).to.eq(3);
    expect(MemoryAuditStore.events().filter((e) => !isErasureRecord(e)).map((e) => [e.subject?.type, e.subject?.id, e.redacted])).to.deep.eq([
      ['orders', '1', true],
      ['orders', '1', true],
      ['orders', '3', true],
      ['orders', '4', false],
      ['invoices', '2', false],
    ]);
    expect(erasures().map((e) => [e.subject, e.dataSubject, e.data])).to.deep.eq([
      [{ type: 'orders', id: '1' }, undefined, { redacted: 2 }],
      [{ type: 'orders', id: '3' }, undefined, { redacted: 1 }],
    ]);
  });

  it('counts the events it blanked per subject id, for the ids that had any', async () => {
    await boot();
    await record([order('1'), order('1'), order('3')]);
    expect(await new MemoryAuditReader().redactSubjects(trailConfig(), 'orders', ['1', '2', '3'])).to.deep.eq(
      new Map([
        ['1', 2],
        ['3', 1],
      ]),
    );
  });

  it('leaves erasure records alone when it forgets many subjects', async () => {
    await boot();
    await record([order('1')]);
    const trail = audit().trail();
    await trail.forget({ type: 'orders', id: '1' });
    expect(await trail.forgetSubjects('orders', ['1'])).to.eq(0);
    expect(erasures().map((e) => [e.redacted, e.data])).to.deep.eq([[false, { redacted: 1 }]]);
  });

  it('refuses to read or forget by data subject on a trail that masks or omits it', async () => {
    await boot();
    for (const name of ['masked', 'omitted']) {
      const message = `audit: trail "${name}" masks or omits dataSubject; it cannot be read or erased by data subject`;
      await expect(audit().trail(name).about('users:42')).to.be.rejectedWith(AuditConfigError, message);
      await expect(audit().trail(name).forgetDataSubject('users:42')).to.be.rejectedWith(AuditConfigError, message);
      expect(erasures(name)).to.deep.eq([]);
    }
  });

  it('looks a hashed data subject up by its keyed hash, and records the hash only', async () => {
    await boot(SECRET);
    await record([order('1', 'users:42'), order('2', 'users:7')], 'hashed');
    const hash = auditHash('users:42');
    const trail = audit().trail('hashed');
    expect((await trail.about('users:42')).map((e) => [e.subject?.id, e.dataSubject])).to.deep.eq([['1', hash]]);
    expect(await trail.forgetDataSubject('users:42')).to.eq(1);
    expect(erasures('hashed').map((e) => [e.subject, e.dataSubject])).to.deep.eq([[{ type: 'data_subject', id: hash }, hash]]);
    expect(JSON.stringify(MemoryAuditStore.events('hashed'))).to.not.include('users:42');
  });

  it('refuses a hashed data subject without audit.hashKey.secret', async () => {
    await boot();
    const message = 'audit: trail "hashed" hashes dataSubject without audit.hashKey.secret; a key that is random per process cannot find the events, so it cannot be read or erased by data subject';
    await expect(audit().trail('hashed').about('users:42')).to.be.rejectedWith(AuditConfigError, message);
    await expect(audit().trail('hashed').forgetDataSubject('users:42')).to.be.rejectedWith(AuditConfigError, message);
  });

  it('forgets a person inside a tenant on that tenant only', async () => {
    await boot();
    await inTenant('acme', () => record([order('1', 'users:42')]));
    await inTenant('globex', () => record([order('2', 'users:42')]));
    await inTenant('acme', async () => {
      expect((await audit().trail().about('users:42')).map((e) => e.tenant)).to.deep.eq(['acme']);
      expect(await audit().trail().forgetDataSubject('users:42')).to.eq(1);
    });
    expect(MemoryAuditStore.events().map((e) => [e.tenant, e.subject?.id, e.redacted])).to.deep.eq([
      ['acme', '1', true],
      ['globex', '2', false],
      ['acme', 'users:42', false],
    ]);
    expect((await audit().trail().about('users:42')).map((e) => e.tenant)).to.deep.eq(['acme', 'globex', 'acme']);
  });

  it('forgets many subjects inside a tenant on that tenant only', async () => {
    await boot();
    await inTenant('acme', () => record([order('1')]));
    await inTenant('globex', () => record([order('1')]));
    await inTenant('globex', async () => {
      expect(await audit().trail().forgetSubjects('orders', ['1'])).to.eq(1);
    });
    expect(MemoryAuditStore.events().map((e) => [e.tenant, e.redacted, isErasureRecord(e)])).to.deep.eq([
      ['acme', false, false],
      ['globex', true, false],
      ['globex', false, true],
    ]);
  });

  it('refuses a read by data subject on a reader that does not filter by it', async () => {
    await boot();
    await record([order('1', 'users:42'), order('2', 'users:7')], 'unfiltered');
    const message = 'audit: the reader UnfilteredReader of trail "unfiltered" does not filter by dataSubject';
    await expect(audit().trail('unfiltered').about('users:42')).to.be.rejectedWith(AuditNotSupported, message);
    await expect(audit().trail('unfiltered').aboutEach('users:42').next()).to.be.rejectedWith(AuditNotSupported, message);
  });

  it('refuses a data subject that is empty or longer than the column before it reads or blanks', async () => {
    await boot();
    const message = 'audit: dataSubject must be 1 to 255 characters';
    await expect(audit().trail('bare').about('')).to.be.rejectedWith(AuditConfigError, message);
    await expect(audit().trail('bare').forgetDataSubject('x'.repeat(256))).to.be.rejectedWith(AuditConfigError, message);
    await expect(audit().trail('bare').aboutEach('').next()).to.be.rejectedWith(AuditConfigError, message);
  });

  it('aboutEach walks every page of a person on the trail, oldest first', async () => {
    await boot();
    const inputs: AuditInput[] = [];
    for (let i = 0; i < 260; i++) inputs.push(order(String(i), i % 26 === 25 ? 'users:7' : 'users:42'));
    await record(inputs);
    const pages = await pagesOf(audit().trail().aboutEach('users:42', { limit: 100 }));
    expect(pages.map((p) => [p.connection, p.events.length])).to.deep.eq([
      [undefined, 100],
      [undefined, 100],
      [undefined, 50],
    ]);
    const seqs = pages.flatMap((p) => p.events.map((e) => e.seq));
    expect(seqs).to.deep.eq([...seqs].sort((a, b) => a - b));
    expect(pages.flatMap((p) => p.events).every((e) => e.dataSubject === 'users:42')).to.eq(true);
  });

  it('aboutEach walks a reader that implements only list with the default listEach, on one connection', async () => {
    await boot();
    await record([order('1', 'users:42'), order('2', 'users:42'), order('3', 'users:42')], 'listonly');
    const pages = await pagesOf(audit().trail('listonly').aboutEach('users:42', { limit: 2, order: 'desc' }));
    expect(pages.map((p) => [p.connection, p.events.map((e) => e.subject?.id)])).to.deep.eq([
      [undefined, ['1', '2']],
      [undefined, ['3']],
    ]);
    expect(ListOnlyReader.reads).to.eq(2);
  });

  it('aboutEach refuses a masked data subject and a bad limit at the first page', async () => {
    await boot();
    await expect(audit().trail('masked').aboutEach('users:42').next()).to.be.rejectedWith(AuditConfigError, 'audit: trail "masked" masks or omits dataSubject; it cannot be read or erased by data subject');
    await expect(audit().trail().aboutEach('users:42', { limit: 0 }).next()).to.be.rejectedWith(AuditConfigError, 'audit: limit must be an integer from 1 to 1000');
  });

  it('the default listEach ends after one empty read with limit 0, and walks a descending filter oldest first, each event once', async () => {
    await boot();
    await record([order('1'), order('2'), order('3'), order('4'), order('5')]);
    const reader = new ListOnlyReader();
    expect(await pagesOf(reader.listEach(trailConfig(), { order: 'asc', limit: 0 }))).to.deep.eq([]);
    expect(ListOnlyReader.reads).to.eq(1);
    const pages = await pagesOf(reader.listEach(trailConfig(), { order: 'desc', limit: 2 }));
    expect(pages.map((p) => p.events.map((e) => e.seq))).to.deep.eq([[1, 2], [3, 4], [5]]);
  });

  describe('beforeSeq', () => {
    it('pages one data subject newest first on a hashed trail', async () => {
      await boot(SECRET);
      await record([order('1', 'user:7'), order('2', 'user:8'), order('3', 'user:7'), order('4', 'user:7')], 'beforeseq');
      const trail = audit().trail('beforeseq');
      const first = await trail.about('user:7', { order: 'desc', limit: 2 });
      expect(first.map((e) => e.subject?.id)).to.deep.eq(['4', '3']);
      const second = await trail.about('user:7', { order: 'desc', limit: 2, beforeSeq: first[1].seq });
      expect(second.map((e) => e.subject?.id)).to.deep.eq(['1']);
    });

    it('bounds of, byActor and since too', async () => {
      await boot();
      await record([order('1'), order('1'), order('1')]);
      const trail = audit().trail();
      const below = { beforeSeq: 3, order: 'desc' } as const;
      const reads = [trail.of({ type: 'orders', id: '1' }, below), trail.byActor(MemoryAuditStore.events()[0].actor, below), trail.since(1, below)];
      expect((await Promise.all(reads)).map((events) => events.map((e) => e.seq))).to.deep.eq([[2, 1], [2, 1], [2]]);
    });

    it('refuses a reader that ignores beforeSeq', async () => {
      await boot();
      await record([order('1', 'user:7'), order('2', 'user:7')], 'nobefore');
      const trail = audit().trail('nobefore');
      const [newest] = await trail.about('user:7', { order: 'desc', limit: 1 });
      const message = 'audit: the reader IgnoresBeforeSeq of trail "nobefore" does not filter by beforeSeq';
      await expect(trail.about('user:7', { order: 'desc', beforeSeq: newest.seq })).to.be.rejectedWith(AuditNotSupported, message);
      await expect(trail.of({ type: 'orders', id: '2' }, { beforeSeq: newest.seq })).to.be.rejectedWith(AuditNotSupported, message);
      await expect(pagesOf(trail.aboutEach('user:7', { beforeSeq: newest.seq, source: 'orders' }))).to.be.rejectedWith(AuditNotSupported, message);
      await expect(pagesOf(trail.sinceEach(0, { beforeSeq: newest.seq, source: 'orders' }))).to.be.rejectedWith(AuditNotSupported, message);
    });

    it('is a position on one connection: aboutEach and sinceEach need query.source with it', async () => {
      await boot();
      await record([order('1', 'user:7'), order('2', 'user:7')], 'default');
      const trail = audit().trail('default');
      await expect(pagesOf(trail.aboutEach('user:7', { beforeSeq: 2 }))).to.be.rejectedWith(AuditConfigError, /beforeSeq is a position on one connection/);
      await expect(pagesOf(trail.sinceEach(0, { beforeSeq: 2 }))).to.be.rejectedWith(AuditConfigError, /beforeSeq is a position on one connection/);
      const walks = [trail.aboutEach('user:7', { beforeSeq: 2, source: 'orders' }), trail.sinceEach(0, { beforeSeq: 2, source: 'orders' })];
      for (const pages of await Promise.all(walks.map(pagesOf))) expect(pages.map((p) => [p.connection, p.events.map((e) => e.seq)])).to.deep.eq([['orders', [1]]]);
    });
  });

  describe('aboutUnavailable', () => {
    it('names why a trail cannot be read by data subject', async () => {
      await boot();
      expect(await aboutUnavailable(trailConfig('hashed'))).to.match(/audit\.hashKey\.secret/);
      expect(await aboutUnavailable(trailConfig('masked'))).to.match(/masks or omits/);
      expect(await aboutUnavailable(trailConfig('omitted'))).to.match(/masks or omits/);
      expect(await aboutUnavailable(trailConfig('noreader'))).to.match(/cannot be read from this application/);
      expect(await aboutUnavailable(trailConfig('nostore'))).to.match(/no AuditStore is registered under that name/);
    });

    it('is undefined for a trail about() can read, and reads nothing', async () => {
      await boot(SECRET);
      expect(await aboutUnavailable(trailConfig('default'))).to.eq(undefined);
      expect(await aboutUnavailable(trailConfig('hashed'))).to.eq(undefined);
      expect(ListOnlyReader.reads).to.eq(0);
      expect(await aboutUnavailable(trailConfig('listonly'))).to.eq(undefined);
      expect(ListOnlyReader.reads).to.eq(0);
    });

    it('gives the answer about() gives on the same trail', async () => {
      await boot();
      for (const name of ['default', 'bare', 'hashed', 'masked', 'omitted', 'noreader', 'nostore']) {
        const refusal = await audit().trail(name).about('users:42').then(
          () => undefined,
          (err: Error) => err.message,
        );
        expect(await aboutUnavailable(trailConfig(name)), name).to.eq(refusal);
      }
    });

    it('lets any other failure through, as about() does', async () => {
      await boot();
      await expect(audit().trail('broken').about('users:42')).to.be.rejectedWith('the reader cannot be built');
      await expect(aboutUnavailable(trailConfig('broken'))).to.be.rejectedWith('the reader cannot be built');
    });

    it('looks the hash secret and the store up in the container it is given', async () => {
      class OwnStore extends MemoryAuditStore {}
      app = await createTestApp({
        scope: 'child',
        bootstrap: false,
        config: { logger: SILENT, audit: { hashKey: { secret: SECRET }, trails: { own: { store: 'OwnStore', hash: ['dataSubject'] } } } },
        register: (container) => {
          container.register(OwnStore).as(AuditStore);
        },
      });
      const config = trailConfig('own', app.container);
      expect(await aboutUnavailable(config, app.container)).to.eq(undefined);
      expect(await aboutUnavailable(config)).to.match(/audit\.hashKey\.secret/);
      expect(await aboutUnavailable({ ...config, hash: [] })).to.match(/names the store "OwnStore"/);
    });
  });
});
