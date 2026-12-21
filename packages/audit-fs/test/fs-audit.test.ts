import 'mocha';
import { expect } from 'chai';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '@spinajs/log';
import { AuditConfigError, AuditContext, AuditWriteFailed, audit, auditHash } from '@spinajs/audit';
import type { StoredAuditEvent } from '@spinajs/audit';
import { MemoryAuditStore, TestAuditContext } from '@spinajs/audit/testing';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { FsMiddleware, fsNative, fsService, getFs } from '@spinajs/fs';
import type { IFsLocalOptions } from '@spinajs/fs';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { fsAuditSubject } from '../src/index.js';

const root = join(tmpdir(), `spinajs-audit-fs-${process.pid}`);
const NATIVE = ['archive', 'uploads', 'plain', 'strict-fs', 'browsable', 'contracts', 'private', 'starred'];
const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] };

const AUDIT = {
  // One try on `strict`: a store failure reaches the caller at once and cannot be consumed by a deferred flush of `files`.
  trails: {
    files: { store: 'MemoryAuditStore', onFailure: 'continue' },
    strict: { store: 'MemoryAuditStore', onFailure: 'reject', retry: { attempts: 1 } },
    hashed: { store: 'MemoryAuditStore', onFailure: 'reject', hash: ['data.path'] },
    masked: { store: 'MemoryAuditStore', onFailure: 'reject', mask: ['data.path'] },
    starred: { store: 'MemoryAuditStore', onFailure: 'reject', omit: ['data.*'] },
  },
  hashKey: { secret: 'audit-fs-test-secret-of-32-chars-or-more' },
  fs: {
    trail: 'files',
    providers: {
      archive: {},
      uploads: { access: ['read', 'write', 'delete', 'share'] },
      tmp: {},
      'tmp-archive': {},
      'strict-fs': { trail: 'strict' },
      browsable: { access: ['read', 'stat', 'list'] },
      signed: {},
      contracts: { trail: 'hashed' },
      private: { trail: 'masked' },
      starred: { trail: 'starred' },
      retired: {},
    },
  },
};

function fsConfig() {
  return {
    defaultProvider: 'plain',
    providers: [
      ...NATIVE.map((name) => ({ service: 'fsNative', name, basePath: join(root, name) })),
      { service: 'fsTemp', name: 'tmp', provider: 'plain', cleanup: false },
      { service: 'fsTemp', name: 'tmp-archive', provider: 'archive', cleanup: false },
      { service: 'SignedFs', name: 'signed', basePath: join(root, 'signed') },
    ],
  };
}

@Injectable('fs')
@PerInstanceCheck()
class SignedFs extends fsNative<IFsLocalOptions> {
  protected override doSignedUrl(path: string): Promise<string> {
    return Promise.resolve(`https://files.test/${path}`);
  }
}

class Refuser extends FsMiddleware {
  public static active = false;
  public override order = 100;

  public override isEnabled(): boolean {
    return Refuser.active;
  }

  public before(): Promise<void> {
    return Promise.reject(new Forbidden('no'));
  }
}

class StampFails extends FsMiddleware {
  public static active = false;
  public override order = 100;

  public override isEnabled(): boolean {
    return StampFails.active;
  }

  public before(): Promise<void> {
    return Promise.resolve();
  }

  public override after(): Promise<unknown> {
    return Promise.reject(new RangeError('the owner stamp failed'));
  }
}

class LateStampFails extends FsMiddleware {
  public static active = false;
  public override order = 950;

  public override isEnabled(): boolean {
    return LateStampFails.active;
  }

  public before(): Promise<void> {
    return Promise.resolve();
  }

  public override after(): Promise<unknown> {
    return Promise.reject(new RangeError('a late hook failed'));
  }
}

async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
}

async function recorded(trail = 'files'): Promise<readonly StoredAuditEvent[]> {
  await audit().flush();
  return MemoryAuditStore.events(trail);
}

const dataOf = (event: StoredAuditEvent): Readonly<Record<string, unknown>> => event.data;
const shape = (event: StoredAuditEvent) => ({ kind: event.kind, action: event.action, subject: event.subject, outcome: event.outcome, actor: event.actor });
const expected = (kind: string, action: string, id: string, outcome = 'ok') => ({ kind, action, subject: { type: 'fs', id }, outcome, actor: 'user:42' });

function seed(provider: string, path: string, content = 'x'): void {
  writeFileSync(join(root, provider, path), content);
}

describe('FsAuditMiddleware', function () {
  this.timeout(20000);
  let app: TestApp;

  before(async () => {
    for (const name of [...NATIVE, 'signed']) mkdirSync(join(root, name), { recursive: true });
    app = await createTestApp({
      config: { logger: SILENT, fs: fsConfig(), audit: AUDIT },
      register: (container: IContainer) => {
        container.register(TestAuditContext).as(AuditContext);
        container.register(Refuser).as(FsMiddleware);
        container.register(StampFails).as(FsMiddleware);
        container.register(LateStampFails).as(FsMiddleware);
      },
      resolve: [fsService],
    });
  });

  after(async () => {
    await app?.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await audit().flush();
    MemoryAuditStore.clear();
    TestAuditContext.reset();
    TestAuditContext.who.actor = 'user:42';
    Refuser.active = false;
    StampFails.active = false;
    LateStampFails.active = false;
    for (const name of [...NATIVE, 'signed']) seed(name, 'a.txt');
  });

  it('records a read on a listed provider', async () => {
    expect(await getFs('archive').read('a.txt', 'utf-8')).to.equal('x');

    const events = await recorded();
    expect(events.map(shape)).to.deep.equal([expected('read', 'fs.read', 'archive:a.txt')]);
    const { ms, ...data } = dataOf(events[0]);
    expect(data).to.deep.equal({ fs: 'archive', path: 'a.txt', role: 'source', access: ['read'] });
    expect(ms).to.be.a('number');
  });

  it('records nothing for a provider that is not listed', async () => {
    await getFs('plain').read('a.txt');

    expect(await recorded()).to.deep.equal([]);
  });

  it('records writes and deletes only where the provider access lists them', async () => {
    await getFs('archive').write('w.txt', 'x');
    expect(await recorded()).to.deep.equal([]);

    await getFs('uploads').write('w.txt', 'x');
    await getFs('uploads').rm('w.txt');

    const events = await recorded();
    expect(events.map(shape)).to.deep.equal([expected('data', 'fs.write', 'uploads:w.txt'), expected('data', 'fs.rm', 'uploads:w.txt')]);
    expect(dataOf(events[1]).access).to.deep.equal(['delete']);
  });

  it('records each target of a copy that meets its own provider access', async () => {
    await getFs('uploads').copy('a.txt', 'a.txt', getFs('archive'));
    let events = await recorded();
    expect(events.map(shape)).to.deep.equal([expected('read', 'fs.copy', 'uploads:a.txt')]);
    expect(events.map((e) => dataOf(e).role)).to.deep.equal(['source']);

    MemoryAuditStore.clear();
    await getFs('archive').copy('a.txt', 'b.txt', getFs('uploads'));
    events = await recorded();
    expect(events.map(shape)).to.deep.equal([expected('read', 'fs.copy', 'archive:a.txt'), expected('data', 'fs.copy', 'uploads:b.txt')]);
    expect(events.map((e) => dataOf(e).role)).to.deep.equal(['source', 'destination']);
  });

  it('records exists and list only when the provider access lists stat and list', async () => {
    await getFs('archive').exists('a.txt');
    await getFs('archive').list('');
    expect(await recorded()).to.deep.equal([]);

    await getFs('browsable').exists('a.txt');
    await getFs('browsable').list('');
    expect((await recorded()).map(shape)).to.deep.equal([expected('read', 'fs.exists', 'browsable:a.txt'), expected('read', 'fs.list', 'browsable:')]);
  });

  it('records a read through a temporary provider under its own name, not its backend', async () => {
    await getFs('tmp').read('a.txt');
    expect((await recorded()).map(shape)).to.deep.equal([expected('read', 'fs.read', 'tmp:a.txt')]);

    MemoryAuditStore.clear();
    await getFs('tmp-archive').read('a.txt');
    expect((await recorded()).map(shape)).to.deep.equal([expected('read', 'fs.read', 'tmp-archive:a.txt')]);
  });

  it('records a missing file as failed; the caller gets the fs error', async () => {
    const err = await rejection(() => getFs('archive').read('missing.txt'));

    expect(err).to.be.instanceOf(Error);
    const events = await recorded();
    expect(events.map(shape)).to.deep.equal([expected('read', 'fs.read', 'archive:missing.txt', 'failed')]);
    expect(dataOf(events[0]).error).to.equal((err as Error).constructor.name);
  });

  it('records a refusal of an earlier middleware as denied, with no IO', async () => {
    Refuser.active = true;

    const err = await rejection(() => getFs('uploads').write('denied.txt', 'x'));

    expect(err).to.be.instanceOf(Forbidden);
    expect(existsSync(join(root, 'uploads', 'denied.txt'))).to.equal(false);
    const events = await recorded();
    expect(events.map(shape)).to.deep.equal([expected('data', 'fs.write', 'uploads:denied.txt', 'denied')]);
    expect(dataOf(events[0])).to.not.have.property('ms');
    expect(dataOf(events[0]).error).to.equal('Forbidden');
  });

  it('records a key longer than the subject column by its sha256, with the whole path in data', async () => {
    const path = `${'d'.repeat(150)}/${'f'.repeat(146)}.txt`;

    await rejection(() => getFs('archive').read(path));

    const [event] = await recorded();
    expect(event.subject?.id).to.equal(createHash('sha256').update(`archive:${path}`).digest('hex'));
    expect(event.subject?.id).to.match(/^[0-9a-f]{64}$/);
    expect(dataOf(event).path).to.equal(path);
  });

  it('rejects a read on a reject trail whose store fails, and answers it on a continue trail', async () => {
    await getFs('strict-fs').read('a.txt');
    // a reject trail writes before the action returns: no flush
    expect(MemoryAuditStore.events('strict').map((e) => e.subject?.id)).to.deep.equal(['strict-fs:a.txt']);

    MemoryAuditStore.failNext(10);
    let data: unknown;
    const err = await rejection(async () => {
      data = await getFs('strict-fs').read('a.txt');
    });
    expect(err).to.be.instanceOf(AuditWriteFailed);
    expect(data).to.equal(undefined);

    expect(await getFs('archive').read('a.txt', 'utf-8')).to.equal('x');
  });

  it('writes the events of every trail of an action when one trail rejects, then rejects', async () => {
    MemoryAuditStore.failNext(1);

    const err = await rejection(() => getFs('strict-fs').copy('a.txt', 'copied.txt', getFs('uploads')));

    expect(err).to.be.instanceOf(AuditWriteFailed);
    expect(existsSync(join(root, 'uploads', 'copied.txt'))).to.equal(true);
    expect(MemoryAuditStore.events('strict')).to.deep.equal([]);
    expect((await recorded()).map(shape)).to.deep.equal([expected('data', 'fs.copy', 'uploads:copied.txt')]);
  });

  it('writes the denied events of every trail when one trail rejects', async () => {
    Refuser.active = true;
    MemoryAuditStore.failNext(1);

    const err = await rejection(() => getFs('strict-fs').copy('a.txt', 'refused.txt', getFs('uploads')));

    expect(err).to.be.instanceOf(Forbidden);
    expect(MemoryAuditStore.events('strict')).to.deep.equal([]);
    expect((await recorded()).map(shape)).to.deep.equal([expected('data', 'fs.copy', 'uploads:refused.txt', 'denied')]);
  });

  it('records a signed url as an action with the share access', async () => {
    expect(getFs('signed')).to.be.instanceOf(SignedFs);
    expect(await getFs('signed').signedUrl('a.txt')).to.equal('https://files.test/a.txt');

    const events = await recorded();
    expect(events.map(shape)).to.deep.equal([expected('action', 'fs.signedUrl', 'signed:a.txt')]);
    expect(dataOf(events[0]).access).to.deep.equal(['share']);
  });

  it('records a write whose later after hook failed as ok with the error: the file is written', async () => {
    StampFails.active = true;

    const err = await rejection(() => getFs('uploads').write('stamped.txt', 'x'));

    expect(err).to.be.instanceOf(RangeError);
    expect(existsSync(join(root, 'uploads', 'stamped.txt'))).to.equal(true);
    const events = await recorded();
    expect(events.map(shape)).to.deep.equal([expected('data', 'fs.write', 'uploads:stamped.txt')]);
    expect(dataOf(events[0]).error).to.equal('RangeError');

    MemoryAuditStore.clear();
    StampFails.active = false;
    LateStampFails.active = true;
    await rejection(() => getFs('uploads').write('stamped-late.txt', 'x'));
    const late = await recorded();
    expect(late.map(shape)).to.deep.equal([expected('data', 'fs.write', 'uploads:stamped-late.txt')]);
    expect(dataOf(late[0])).to.not.have.property('error');
  });

  it('records a hashed path under a subject with the same hash, the path nowhere in clear', async () => {
    await getFs('contracts').read('a.txt');

    const [event] = MemoryAuditStore.events('hashed');
    expect(event.subject).to.deep.equal({ type: 'fs', id: `contracts:${auditHash('a.txt')}` });
    expect(dataOf(event).path).to.equal(auditHash('a.txt'));
    expect(dataOf(event)).to.not.have.property('subjectOmitted');
    expect(JSON.stringify(event)).to.not.include('a.txt');
  });

  it('records a masked path with no subject and says so', async () => {
    await getFs('private').read('a.txt');

    const [event] = MemoryAuditStore.events('masked');
    expect(event.subject).to.equal(undefined);
    expect(dataOf(event).path).to.equal('***');
    expect(dataOf(event).subjectOmitted).to.equal(true);
    expect(JSON.stringify(event)).to.not.include('a.txt');
  });

  it('records no subject on a trail that omits every data field', async () => {
    await getFs('starred').read('a.txt');

    const [event] = MemoryAuditStore.events('starred');
    expect(event.subject).to.equal(undefined);
    expect(JSON.stringify(event)).to.not.include('a.txt');
  });

  it('names the subject a file is stored under, for of()', async () => {
    await getFs('contracts').read('a.txt');
    await getFs('archive').read('a.txt');

    expect(fsAuditSubject('archive', 'a.txt')).to.deep.equal({ type: 'fs', id: 'archive:a.txt' });
    const events = await audit().trail('hashed').of(fsAuditSubject('contracts', 'a.txt'));
    expect(events.map((e) => e.action)).to.deep.equal(['fs.read']);
  });

  it('finds the events of a file by every form of its path that the fs reads as that file', async () => {
    mkdirSync(join(root, 'contracts', 'dir'), { recursive: true });
    seed('contracts', 'dir/secret.txt');
    await getFs('contracts').read('./dir//secret.txt');
    await getFs('archive').read('./a.txt');

    for (const path of ['./dir//secret.txt', '/dir/secret.txt', 'dir\\secret.txt', join(root, 'contracts', 'dir', 'secret.txt')]) {
      const events = await audit().trail('hashed').of(fsAuditSubject('contracts', path));
      expect(events.map((e) => e.action), path).to.deep.equal(['fs.read']);
    }
    await audit().flush();
    expect(await audit().trail('files').of(fsAuditSubject('archive', './a.txt'))).to.have.length(1);
  });

  it('names the subject of a listed provider that is not published by the path under its root', () => {
    expect(fsAuditSubject('retired', './dir//a.txt')).to.deep.equal({ type: 'fs', id: 'retired:dir/a.txt' });
  });

  it('refuses to name a subject for a hidden path or an unlisted provider', () => {
    expect(() => fsAuditSubject('private', 'a.txt')).to.throw(AuditConfigError, /masks or omits data\.path/);
    expect(() => fsAuditSubject('plain', 'a.txt')).to.throw(AuditConfigError, /not listed in audit\.fs\.providers/);
  });
});

describe('FsAuditMiddleware configuration', function () {
  this.timeout(20000);

  after(() => rmSync(root, { recursive: true, force: true }));

  it('fails the boot on an unknown access kind', async () => {
    const section = { ...AUDIT, fs: { trail: 'files', providers: { x: { access: ['read', 'execute'] } } } };

    const err = await rejection(() => createTestApp({ config: { logger: SILENT, fs: fsConfig(), audit: section }, resolve: [fsService] }));

    expect(String(err)).to.match(/audit\.fs\.providers\.x\.access\.1 must be equal to one of the allowed values/);
  });

  it('refuses to name a hashed subject without audit.hashKey.secret', async () => {
    const { hashKey: _ignored, ...withoutSecret } = AUDIT;
    const app = await createTestApp({ config: { logger: SILENT, fs: fsConfig(), audit: withoutSecret }, resolve: [fsService] });
    try {
      expect(() => fsAuditSubject('contracts', 'a.txt')).to.throw(AuditConfigError, /without audit\.hashKey\.secret/);
    } finally {
      await app.dispose();
    }
  });
});
