import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { EmailVerificationStore } from '../src/contracts.js';
import { DomainLists } from '../src/lists.js';
import { MemoryEmailVerificationStore } from '../src/stores/memory.js';
import { boot, shutdown } from './support.js';

const TYPES = [EmailVerificationStore, MemoryEmailVerificationStore];
const bootLists = () => boot(DomainLists, { lists: { refreshSeconds: 1, sources: [] } }, TYPES);
const store = () => DI.resolve(MemoryEmailVerificationStore);

function failLoads(): () => void {
  const proto = MemoryEmailVerificationStore.prototype;
  const original = Object.getOwnPropertyDescriptor(proto, 'loadLists')!;
  proto.loadLists = async () => {
    throw new Error('down');
  };
  return () => void Object.defineProperty(proto, 'loadLists', original);
}

function hangLoads(): () => void {
  const proto = MemoryEmailVerificationStore.prototype;
  const original = Object.getOwnPropertyDescriptor(proto, 'loadLists')!;
  proto.loadLists = () => new Promise<never>(() => undefined);
  return () => void Object.defineProperty(proto, 'loadLists', original);
}

describe('DomainLists', () => {
  afterEach(shutdown);

  it('reloads on refresh only when the list version moved', async () => {
    const lists = await bootLists();
    const s = await store();
    let loads = 0;
    const load = s.loadLists.bind(s);
    s.loadLists = async () => {
      loads++;
      return load();
    };
    await lists.refresh();
    expect(loads).to.eq(0);
    await s.upsertEntries([{ domain: 'new.com', kind: 'block', source: 'admin' }]);
    await lists.refresh();
    expect(loads).to.eq(1);
    expect(lists.match('block', 'new.com')).to.eq('admin');
  });

  it('matches block-mx hosts by label suffix', async () => {
    const lists = await bootLists();
    await (await store()).upsertEntries([{ domain: 'mx.trash.io', kind: 'block-mx', source: 'admin' }]);
    await lists.reload();
    expect(lists.match('block-mx', 'a.mx.trash.io')).to.eq('admin');
    expect(lists.match('block-mx', 'mx.trash.io.evil.com')).to.eq(undefined);
  });

  it('starts empty when the store cannot load the lists', async () => {
    const restore = failLoads();
    try {
      expect((await bootLists()).match('block', 'x.com')).to.eq(undefined);
    } finally {
      restore();
    }
  });

  it('recovers on a later refresh after a failed first load', async () => {
    const restore = failLoads();
    let lists: DomainLists;
    try {
      lists = await bootLists();
    } finally {
      restore();
    }
    await (await store()).upsertEntries([{ domain: 'later.com', kind: 'block', source: 'admin' }]);
    await lists.refresh();
    expect(lists.match('block', 'later.com')).to.eq('admin');
  });

  it('keeps the newest snapshot when reloads overlap', async () => {
    const lists = await bootLists();
    const s = await store();
    const load = s.loadLists.bind(s);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    let started!: () => void;
    const slowStarted = new Promise<void>((resolve) => (started = resolve));
    s.loadLists = async () => {
      const entries = await load();
      if (first) {
        first = false;
        started();
        await gate;
      }
      return entries;
    };
    try {
      const slow = lists.reload();
      await slowStarted;
      await s.upsertEntries([{ domain: 'late.com', kind: 'block', source: 'admin' }]);
      await lists.reload();
      release();
      await slow;
      expect(lists.match('block', 'late.com')).to.eq('admin');
    } finally {
      release();
      s.loadLists = load;
    }
  });

  it('installs an older good reload when a newer one fails', async () => {
    const lists = await bootLists();
    const s = await store();
    await s.upsertEntries([{ domain: 'old.com', kind: 'block', source: 'admin' }]);
    const load = s.loadLists.bind(s);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    let started!: () => void;
    const slowStarted = new Promise<void>((resolve) => (started = resolve));
    s.loadLists = async () => {
      if (++calls === 1) {
        const entries = await load();
        started();
        await gate;
        return entries;
      }
      throw new Error('down');
    };
    try {
      const slow = lists.reload();
      await slowStarted;
      await lists.reload().catch(() => undefined);
      release();
      await slow;
      expect(lists.match('block', 'old.com')).to.eq('admin');
    } finally {
      release();
      s.loadLists = load;
    }
  });

  it('prefers the admin source when two sources list one domain', async () => {
    const lists = await bootLists();
    const s = await store();
    await s.replaceSource('sync', 'block', ['dup.com']);
    await s.upsertEntries([{ domain: 'dup.com', kind: 'block', source: 'admin' }]);
    await lists.reload();
    expect(lists.match('block', 'dup.com')).to.eq('admin');
  });

  it('finishes resolving within timeoutMs when the store never answers, with empty lists', async () => {
    const restore = hangLoads();
    try {
      const started = Date.now();
      const lists = await boot(DomainLists, { timeoutMs: 50, lists: { refreshSeconds: 1, sources: [] } }, TYPES);
      expect(Date.now() - started).to.be.lessThan(2000);
      expect(lists.match('block', 'x.com')).to.eq(undefined);
    } finally {
      restore();
    }
  });

  it('bounds a refresh by timeoutMs and runs one refresh at a time', async () => {
    const lists = await boot(DomainLists, { timeoutMs: 50, lists: { refreshSeconds: 1, sources: [] } }, TYPES);
    const s = await store();
    const version = s.listVersion.bind(s);
    let versions = 0;
    s.listVersion = () => {
      versions++;
      return new Promise<string>(() => undefined);
    };
    try {
      const results = await Promise.allSettled([lists.refresh(), lists.refresh()]);
      expect(results.map((r) => r.status)).to.deep.eq(['rejected', 'rejected']);
      expect(versions).to.eq(1);
    } finally {
      s.listVersion = version;
    }
  });

  it('refreshes again after a store call hung past timeoutMs', async () => {
    const lists = await boot(DomainLists, { timeoutMs: 50, lists: { refreshSeconds: 1, sources: [] } }, TYPES);
    const s = await store();
    const version = s.listVersion.bind(s);
    let versions = 0;
    s.listVersion = () => (++versions === 1 ? new Promise<string>(() => undefined) : version());
    try {
      let failure: unknown;
      await lists.refresh().catch((e: unknown) => {
        failure = e;
      });
      expect(failure).to.be.instanceOf(Error);
      await s.upsertEntries([{ domain: 'after-hang.com', kind: 'block', source: 'admin' }]);
      await lists.refresh();
      expect(versions).to.be.greaterThan(1);
      expect(lists.match('block', 'after-hang.com')).to.eq('admin');
    } finally {
      s.listVersion = version;
    }
  });

  it('loads nothing and polls nothing while disabled', async () => {
    let calls = 0;
    const proto = MemoryEmailVerificationStore.prototype;
    const load = Object.getOwnPropertyDescriptor(proto, 'loadLists')!;
    const version = Object.getOwnPropertyDescriptor(proto, 'listVersion')!;
    proto.loadLists = async () => (calls++, []);
    proto.listVersion = async () => (calls++, '');
    try {
      const lists = await boot(DomainLists, { enabled: false, lists: { refreshSeconds: 1, sources: [] } }, TYPES);
      expect(calls).to.eq(0);
      expect((lists as unknown as { Timer: unknown }).Timer).to.eq(undefined);
    } finally {
      Object.defineProperty(proto, 'loadLists', load);
      Object.defineProperty(proto, 'listVersion', version);
    }
  });
});
