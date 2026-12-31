import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AuthzConfigError, SYSTEM } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { principalSubjectKey } from '@spinajs/authz-rbac';
import { userPrincipal } from '@spinajs/authz-testing';
import { Configuration } from '@spinajs/configuration';
import { DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import type { Class, Factory } from '@spinajs/di';
import { FILE_PROVIDER, FILE_PROVIDER_INSTANCES, FILE_PROVIDER_INSTANCES_TOKEN, FsBootstrapper, fsNative, fsWrapper } from '@spinajs/fs';
import type { IFsLocalOptions, fs } from '@spinajs/fs';
import type { IUploadedFile } from '@spinajs/http';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

import { AuthzFsAcl_2026_10_17_00_00_00, AuthzUploadMiddleware, FS_ACL_CONNECTION, FsAcl, FsAclRecord, FsAclRelation, OrmFileAclStore, fromFsPath } from '../src/index.js';
import { fileAclStore } from '../src/acl/shared.js';
import { FakeConfiguration } from './helpers.js';
import { ALICE, ANY_USER, BOB } from './support/acl-contract.js';
import { FakeAuthz } from './support/fake-authz.js';
import { installQuietLog } from './support/log.js';
import { MemoryFileAclStore } from './support/memory-acl-store.js';
import { useMiddleware } from './support/mw-setup.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** Stands for a tenant provider of `@spinajs/tenancy/fs`: authz-fs has no dependency on tenancy. */
@Injectable('fs')
@PerInstanceCheck()
class fsScopedProbe extends fsWrapper {
  public override get ScopedPaths(): boolean {
    return true;
  }
}

/** The principal's own key only, so no RbacService of an authz host is resolved. */
class OwnKeyRelation extends FsAclRelation {
  protected override async subjectKeys(principal: Principal): Promise<readonly string[]> {
    return [principalSubjectKey(principal)];
  }
}

/** The getFs() lookup FsBootstrapper registers at app start, which fsWrapper.resolve() needs; removed after the suite. */
function useProviderLookup(): void {
  let added: Class<unknown> | Factory<unknown> | undefined;
  before(() => {
    if (DI.RootContainer.hasRegistered(FILE_PROVIDER)) return;
    new FsBootstrapper().bootstrap();
    added = DI.RootContainer.Registry.getTypes(FILE_PROVIDER.key, false)[0];
  });
  after(() => {
    if (added) DI.RootContainer.unregister(FILE_PROVIDER.key, added);
    added = undefined;
  });
}

const publish = (provider: fs): void => void DI.register(provider).asMapValue(FILE_PROVIDER_INSTANCES, provider.Name);

/** fsScopedProbe `name` on a native `${name}-raw` over `basePath`; only the native is published in root. */
async function unpublishedScoped(name: string, basePath: string): Promise<fs> {
  publish(new fsNative<IFsLocalOptions>({ name: `${name}-raw`, basePath }));
  const scoped = new fsScopedProbe({ service: 'fsScopedProbe', name, provider: `${name}-raw` });
  await scoped.resolve();
  return scoped;
}

/** fsScopedProbe `name` on a native `${name}-raw` over `basePath`, both published in root. */
async function scopedProvider(name: string, basePath: string): Promise<fs> {
  const scoped = await unpublishedScoped(name, basePath);
  publish(scoped);
  return scoped;
}

class fsPassThrough extends fsWrapper {}

// TENANT_FILES stands for a tenant provider's name.
const TENANT_FILES = 'scoped-uploads';
const SHARED = 'scoped-docs';
const MODES = ['off', 'audit', 'enforce'] as const;
const REFUSED = /file ACL of fs "scoped-uploads": its paths are per scope/;

describe('authz-fs file ACL of a provider whose paths are per scope', function () {
  this.timeout(30000);
  useProviderLookup();

  let orm: Orm | undefined;
  let db: OrmDriver;
  let config: Configuration;
  let undoLog: (() => void) | undefined;
  let dir: string;
  let scopedFiles: fs;
  const plainFiles = { Name: TENANT_FILES, BasePath: '' };
  const store = new OrmFileAclStore();
  const alice = userPrincipal('alice');
  const acl = (principal: Principal, authz = new FakeAuthz()) => new FsAcl({ service: async () => authz, principal: () => principal, log: { warn: () => undefined }, store: async () => store });
  const rowsOf = async (fsName: string): Promise<number> => {
    const rows: unknown = await db.select().from('fs_acl').where({ fs: fsName });
    return Array.isArray(rows) ? rows.length : 0;
  };
  /** Publishes TENANT_FILES as the scoped provider, or as a plain one of the same name. */
  const scope = (on: boolean): void => {
    if (on) publish(scopedFiles);
    else DI.register(plainFiles).asMapValue(FILE_PROVIDER_INSTANCES, TENANT_FILES);
  };

  before(async () => {
    undoLog = installQuietLog();
    DI.register(FakeConfiguration).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
    config = await DI.resolve<Configuration>(Configuration);
    // StrictTableCheck off: fs_acl is made after the boot, and MigrationCheck 'off' does not skip the table check.
    config.set(['db'], {
      DefaultConnection: 'sqlite',
      MigrationCheck: 'off',
      StrictTableCheck: false,
      Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite', Migration: { Table: 'orm_migrations' } }],
      Aliases: { [FS_ACL_CONNECTION]: 'default' },
    });
    orm = await DI.resolve<Orm>(Orm);
    db = orm.Connections.get('default')!;
    await new AuthzFsAcl_2026_10_17_00_00_00().up(db);
    await orm.reloadTableInfo({ models: [FsAclRecord] });
    dir = mkdtempSync(join(tmpdir(), 'authz-fs-scoped-'));
    scopedFiles = await scopedProvider(TENANT_FILES, dir);
    DI.register({ Name: SHARED, BasePath: '' }).asMapValue(FILE_PROVIDER_INSTANCES, SHARED);
    scope(false);
  });

  after(async () => {
    for (const name of [TENANT_FILES, `${TENANT_FILES}-raw`, SHARED]) DI.get(FILE_PROVIDER_INSTANCES_TOKEN)?.delete(name);
    rmSync(dir, { recursive: true, force: true });
    for (const c of new Set(orm?.Connections.values() ?? [])) await c.disconnect().catch(() => undefined);
    DI.uncache(Orm);
    DI.uncache(Configuration);
    DI.unregister(FakeConfiguration);
    DI.unregister(SqliteOrmDriver);
    undoLog?.();
  });

  beforeEach(() => config.set(['authz', 'fs'], undefined));
  afterEach(() => scope(false));

  it('while the same provider name is not scoped its file ACL works as before', async () => {
    await acl(alice).grant(TENANT_FILES, 'plain/a.pdf', ALICE, 'viewer');
    expect(await store.holds(TENANT_FILES, ['plain/a.pdf'], ['user:alice'], 'viewer', new Date())).to.equal(true);
    await acl(SYSTEM).revoke(TENANT_FILES, 'plain/a.pdf', ALICE, 'viewer');
    expect(await rowsOf(TENANT_FILES)).to.equal(0);
  });

  it('refuses every read and write of the ACL of a scoped provider, in mode off too, and writes nothing', async () => {
    await store.grant({ fs: TENANT_FILES, path: 'reports/q1.pdf', subject: ALICE, relation: 'viewer' });
    scope(true);
    for (const mode of MODES) {
      config.set(['authz', 'fs'], { [TENANT_FILES]: { mode }, [SHARED]: { mode } });
      await expect(acl(alice).grant(TENANT_FILES, 'reports/q1.pdf', ANY_USER, 'viewer'), mode).to.be.rejectedWith(AuthzConfigError, REFUSED);
      // before the fs:manage decision: a principal the policy refuses gets the refusal, not AccessDenied
      await expect(acl(alice, new FakeAuthz(() => false)).revoke(TENANT_FILES, 'reports/q1.pdf', ALICE, 'viewer'), mode).to.be.rejectedWith(AuthzConfigError, REFUSED);
      await expect(acl(SYSTEM).list(TENANT_FILES, 'reports/q1.pdf'), mode).to.be.rejectedWith(AuthzConfigError, REFUSED);
      await expect(store.holds(TENANT_FILES, ['reports/q1.pdf'], ['user:alice'], 'viewer', new Date()), mode).to.be.rejectedWith(AuthzConfigError, REFUSED);
      await expect(store.list(TENANT_FILES, 'reports/q1.pdf'), mode).to.be.rejectedWith(AuthzConfigError, REFUSED);
      await expect(store.ownerOf(TENANT_FILES, 'reports/q1.pdf'), mode).to.be.rejectedWith(AuthzConfigError, REFUSED);
      await expect(store.grant({ fs: TENANT_FILES, path: 'x.pdf', subject: BOB, relation: 'viewer' }), mode).to.be.rejectedWith(AuthzConfigError, REFUSED);
      await expect(store.revoke(TENANT_FILES, 'reports/q1.pdf', 'user:alice', 'viewer'), mode).to.be.rejectedWith(AuthzConfigError, REFUSED);
      await expect(store.setOwnerIfAbsent(TENANT_FILES, 'logo.png', ALICE), mode).to.be.rejectedWith(AuthzConfigError, REFUSED);
      await expect(store.deleteTree(TENANT_FILES, 'reports'), mode).to.be.rejectedWith(AuthzConfigError, REFUSED);
      await expect(store.deletePath(TENANT_FILES, 'reports/q1.pdf'), mode).to.be.rejectedWith(AuthzConfigError, REFUSED);
      // the middleware moves rows onto the destination whatever the destination's mode
      await expect(store.moveTree(SHARED, 'in', TENANT_FILES, 'in'), mode).to.be.rejectedWith(AuthzConfigError, REFUSED);
      await expect(store.movePath(TENANT_FILES, 'reports/q1.pdf', SHARED, 'q1.pdf'), mode).to.be.rejectedWith(AuthzConfigError, REFUSED);
    }
    expect(await rowsOf(TENANT_FILES)).to.equal(1);
    expect(await rowsOf(SHARED)).to.equal(0);
  });

  it('refuses a scoped provider before any connection is resolved', async () => {
    class Unconnected extends OrmFileAclStore {
      protected override driver(): Promise<OrmDriver> {
        throw new Error('a connection was asked for');
      }
    }
    const unconnected = new Unconnected();
    scope(true);
    const calls: Record<string, () => Promise<unknown>> = {
      holds: () => unconnected.holds(TENANT_FILES, ['a.pdf'], ['user:alice'], 'viewer', new Date()),
      list: () => unconnected.list(TENANT_FILES, 'a.pdf'),
      grant: () => unconnected.grant({ fs: TENANT_FILES, path: 'a.pdf', subject: ALICE, relation: 'viewer' }),
      revoke: () => unconnected.revoke(TENANT_FILES, 'a.pdf', 'user:alice', 'viewer'),
      ownerOf: () => unconnected.ownerOf(TENANT_FILES, 'a.pdf'),
      setOwnerIfAbsent: () => unconnected.setOwnerIfAbsent(TENANT_FILES, 'a.pdf', ALICE),
      deleteTree: () => unconnected.deleteTree(TENANT_FILES, ''),
      deletePath: () => unconnected.deletePath(TENANT_FILES, 'a.pdf'),
      moveTree: () => unconnected.moveTree(SHARED, 'in', TENANT_FILES, 'in'),
      movePath: () => unconnected.movePath(TENANT_FILES, 'a.pdf', SHARED, 'a.pdf'),
    };
    for (const [method, call] of Object.entries(calls)) await expect(call(), method).to.be.rejectedWith(AuthzConfigError, REFUSED);
  });

  it('a fromFsPath route on a scoped provider does not read the row that would grant it', async () => {
    expect(await fileAclStore(DI.RootContainer)).to.be.instanceOf(OrmFileAclStore);
    await store.grant({ fs: TENANT_FILES, path: 'shared/q2.pdf', subject: ALICE, relation: 'viewer' });
    const ref = await fromFsPath(TENANT_FILES, 'path')({ params: { path: 'shared/q2.pdf' } });
    const viewer = new OwnKeyRelation('file', 'viewer');
    expect(await viewer.holds(alice, ref)).to.equal(true);

    scope(true);
    await expect(viewer.holds(alice, ref)).to.be.rejectedWith(AuthzConfigError, REFUSED);
  });

  it('a provider whose paths are shared keeps its file ACL in every mode while another one is scoped', async () => {
    scope(true);
    for (const mode of MODES) {
      config.set(['authz', 'fs'], { [TENANT_FILES]: { mode }, [SHARED]: { mode } });
      await acl(alice).grant(SHARED, `${mode}/a.txt`, ALICE, 'viewer');
      expect(await store.holds(SHARED, [`${mode}/a.txt`], ['user:alice'], 'viewer', new Date()), mode).to.equal(true);
      await store.moveTree(SHARED, mode, SHARED, `${mode}-moved`);
      expect(await acl(SYSTEM).list(SHARED, `${mode}-moved/a.txt`), mode).to.have.length(1);
    }
  });

  it('refuses the file ACL of a wrapper that sits on a scoped provider', async () => {
    scope(true);
    const wrapper = new fsPassThrough({ service: 'fsPassThrough', name: 'scoped-wrapper', provider: TENANT_FILES });
    await wrapper.resolve();
    publish(wrapper);
    try {
      await expect(store.holds('scoped-wrapper', ['a.pdf'], ['user:alice'], 'viewer', new Date())).to.be.rejectedWith(AuthzConfigError, /file ACL of fs "scoped-wrapper": its paths are per scope/);
    } finally {
      DI.get(FILE_PROVIDER_INSTANCES_TOKEN)?.delete('scoped-wrapper');
    }
  });

  it('FsAcl on a container that publishes a scoped provider root does not know refuses it before the store', async () => {
    const name = 'scoped-child-files';
    const child = DI.child();
    const memory = new MemoryFileAclStore();
    try {
      child.register(await unpublishedScoped(name, dir)).asMapValue(FILE_PROVIDER_INSTANCES, name);
      const onChild = new FsAcl({ container: child, principal: () => SYSTEM, log: { warn: () => undefined }, store: async () => memory });
      await expect(onChild.grant(name, 'a.pdf', ALICE, 'viewer')).to.be.rejectedWith(AuthzConfigError, /file ACL of fs "scoped-child-files": its paths are per scope/);
      expect(memory.calls).to.deep.equal([]);
    } finally {
      DI.get(FILE_PROVIDER_INSTANCES_TOKEN)?.delete(`${name}-raw`);
      await child.dispose();
    }
  });

  it('a provider scoped in root stays refused through a child container that publishes another provider of that name', async () => {
    scope(true);
    const child = DI.child();
    const memory = new MemoryFileAclStore();
    try {
      child.register(plainFiles).asMapValue(FILE_PROVIDER_INSTANCES, TENANT_FILES);
      const onChild = new FsAcl({ container: child, principal: () => SYSTEM, log: { warn: () => undefined }, store: async () => memory });
      await expect(onChild.list(TENANT_FILES, 'a.pdf')).to.be.rejectedWith(AuthzConfigError, REFUSED);
      expect(memory.calls).to.deep.equal([]);
    } finally {
      await child.dispose();
    }
  });
});

const ENTRIES = {
  'mw-scoped': { mode: 'enforce', stampOwner: true },
  'mw-scoped-audit': { mode: 'audit', stampOwner: true },
  'mw-scoped-off': { mode: 'off' },
  'mw-plain': { mode: 'enforce', stampOwner: true },
};
const MW_REFUSED = /^authz\.fs\.mw-scoped(-audit)? is "(enforce|audit)", whose checks read and keep the file ACL of fs "mw-scoped(-audit)?": its paths are per scope/;

describe('authz-fs checks on file actions of a provider whose paths are per scope', function () {
  this.timeout(30000);
  useProviderLookup();
  const s = useMiddleware(ENTRIES);
  const names: string[] = [];

  /** fsNative `name` over s.base(name, files) published in root; with `scoped`, fsScopedProbe `name` on that native instead. */
  const provider = async (name: string, files: Readonly<Record<string, string>> = {}, scoped = false): Promise<fs> => {
    if (scoped) {
      names.push(name, `${name}-raw`);
      return scopedProvider(name, s.base(name, files));
    }
    const published = s.local(name, files);
    publish(published);
    names.push(name);
    return published;
  };

  /** Through a provider no `authz.fs` entry names, so no check runs. */
  const onDisk = (base: string, path: string): Promise<boolean> => new fsNative<IFsLocalOptions>({ name: 'mw-probe', basePath: join(s.dir, base) }).exists(path);

  afterEach(() => {
    for (const name of names.splice(0)) DI.get(FILE_PROVIDER_INSTANCES_TOKEN)?.delete(name);
  });

  it('an action on a checked scoped provider is refused before any decision, IO or ACL call, for SYSTEM too', async () => {
    const scoped: fs[] = [];
    for (const name of ['mw-scoped', 'mw-scoped-audit']) {
      const target = await provider(name, { 'a.txt': 'A', 'd/b.txt': 'B' }, true);
      scoped.push(target);
      await expect(target.write('new.txt', 'x'), name).to.be.rejectedWith(AuthzConfigError, MW_REFUSED);
      await expect(target.read('a.txt'), name).to.be.rejectedWith(AuthzConfigError, MW_REFUSED);
      await expect(target.exists('a.txt'), name).to.be.rejectedWith(AuthzConfigError, MW_REFUSED);
      await expect(target.list('d'), name).to.be.rejectedWith(AuthzConfigError, MW_REFUSED);
      await expect(target.rm('a.txt'), name).to.be.rejectedWith(AuthzConfigError, MW_REFUSED);
      s.principal = SYSTEM;
      await expect(target.write('new.txt', 'x'), name).to.be.rejectedWith(AuthzConfigError, MW_REFUSED);
      s.principal = userPrincipal('alice');
    }
    const plain = await provider('mw-plain', { 'a.txt': 'A' });
    await expect(plain.copy('a.txt', 'a.txt', scoped[0]), 'copy into it').to.be.rejectedWith(AuthzConfigError, MW_REFUSED);
    expect(s.authz.calls).to.deep.equal([]);
    expect(s.acl.calls).to.deep.equal([]);
    for (const base of ['mw-scoped', 'mw-scoped-audit']) {
      expect(await onDisk(base, 'new.txt'), base).to.equal(false);
      expect(await onDisk(base, 'a.txt'), base).to.equal(true);
    }
  });

  it('AuthzUploadMiddleware refuses an upload to a checked scoped provider before the decision, and leaves mode off alone', async () => {
    await provider('mw-scoped', {}, true);
    await provider('mw-scoped-off', {}, true);
    const original = { size: 1, filepath: '', originalFilename: 'a.png', newFilename: 'a.png', mimetype: 'image/png', hashAlgorithm: false as const };
    const upload: IUploadedFile = { Size: 1, Name: 'a.png', BaseName: 'a.png', Type: 'image/png', Provider: null, OriginalFile: { ...original, toJSON: () => ({ ...original, mtime: null, length: 1 }), toString: () => 'a.png' } };
    const middleware = new AuthzUploadMiddleware({ container: s.child, service: async () => s.authz, principal: () => s.principal, log: { warn: () => undefined } });
    await expect(middleware.beforeUpload(upload, { fs: 'mw-scoped' })).to.be.rejectedWith(AuthzConfigError, MW_REFUSED);
    expect(await middleware.beforeUpload(upload, { fs: 'mw-scoped-off' })).to.equal(upload);
    expect(s.authz.calls).to.deep.equal([]);
  });

  it('a scoped provider in mode off runs unchecked and its file ACL is never read or written', async () => {
    const off = await provider('mw-scoped-off', { 'a.txt': 'A' }, true);
    await off.write('b.txt', 'B');
    expect(await off.read('b.txt', 'utf-8')).to.equal('B');
    expect(await off.exists('a.txt')).to.equal(true);
    expect((await off.list('')).sort()).to.deep.equal(['a.txt', 'b.txt']);
    expect(off.tmppath('.txt')).to.be.a('string');
    await off.rm('b.txt');
    expect(s.authz.calls).to.deep.equal([]);
    expect(s.acl.calls).to.deep.equal([]);
  });

  it('copy and move between a plain and a scoped provider: each target is decided by its own filesystem, no row lands on the scoped one', async () => {
    const plain = await provider('mw-plain', { 'a.txt': 'A', 'b.txt': 'B' });
    const off = await provider('mw-scoped-off', { 'in.txt': 'I' }, true);
    for (const path of ['a.txt', 'b.txt']) await s.acl.grant({ fs: 'mw-plain', path, subject: BOB, relation: 'viewer' });
    await plain.copy('a.txt', 'a-copy.txt', off);
    await plain.move('b.txt', 'b-moved.txt', off);
    await off.move('in.txt', 'in-moved.txt', plain);
    expect(s.errors).to.deep.equal([]);
    expect(s.authz.calls.length).to.be.greaterThan(0);
    expect(s.authz.keys().filter((k) => k.includes('mw-scoped'))).to.deep.equal([]);
    expect(s.acl.rows.map((r) => `${r.fs}:${r.path} ${r.subjectKey}`)).to.deep.equal(['mw-plain:a.txt user:bob']);
    expect((await onDisk('mw-scoped-off', 'b-moved.txt')) && (await onDisk('mw-plain', 'in-moved.txt'))).to.equal(true);
  });

  it('a provider whose paths are shared gets the same decisions and ACL calls whether another provider is scoped or not', async () => {
    const run = async (round: string, scoped: boolean) => {
      s.acl.clear();
      s.authz.calls.length = 0;
      await provider('mw-scoped', {}, scoped);
      const plain = new fsNative<IFsLocalOptions>({ name: 'mw-plain', basePath: s.base(round, { 'a.txt': 'A', 'd/b.txt': 'B' }) });
      publish(plain);
      names.push('mw-plain');
      await s.acl.grant({ fs: 'mw-plain', path: 'd', subject: BOB, relation: 'viewer' });
      await plain.write('new.txt', 'N');
      await plain.read('a.txt');
      await plain.list('d');
      await plain.copy('a.txt', 'a2.txt');
      await plain.move('d', 'e');
      await plain.rm('a.txt');
      return JSON.stringify({ decisions: s.authz.calls, acl: s.acl.calls, rows: s.acl.rows });
    };
    const without = await run('round-1', false);
    expect(await run('round-2', true)).to.equal(without);
    expect(without).to.include('setOwnerIfAbsent');
  });

  it('an action on a checked scoped provider that root does not publish is refused before any decision or IO', async () => {
    names.push('mw-scoped-raw');
    const scoped = await unpublishedScoped('mw-scoped', s.base('mw-scoped', { 'a.txt': 'A' }));
    await expect(scoped.write('new.txt', 'x')).to.be.rejectedWith(AuthzConfigError, MW_REFUSED);
    await expect(scoped.read('a.txt')).to.be.rejectedWith(AuthzConfigError, MW_REFUSED);
    expect(s.authz.calls).to.deep.equal([]);
    expect(s.acl.calls).to.deep.equal([]);
    expect(await onDisk('mw-scoped', 'new.txt')).to.equal(false);
  });

  it('AuthzUploadMiddleware refuses an upload to a scoped provider its own container publishes and root does not', async () => {
    names.push('mw-scoped-raw');
    s.child.register(await unpublishedScoped('mw-scoped', s.base('mw-scoped'))).asMapValue(FILE_PROVIDER_INSTANCES, 'mw-scoped');
    const original = { size: 1, filepath: '', originalFilename: 'a.png', newFilename: 'a.png', mimetype: 'image/png', hashAlgorithm: false as const };
    const upload: IUploadedFile = { Size: 1, Name: 'a.png', BaseName: 'a.png', Type: 'image/png', Provider: null, OriginalFile: { ...original, toJSON: () => ({ ...original, mtime: null, length: 1 }), toString: () => 'a.png' } };
    const middleware = new AuthzUploadMiddleware({ container: s.child, service: async () => s.authz, principal: () => s.principal, log: { warn: () => undefined } });
    await expect(middleware.beforeUpload(upload, { fs: 'mw-scoped' })).to.be.rejectedWith(AuthzConfigError, MW_REFUSED);
    expect(s.authz.calls).to.deep.equal([]);
  });

  it('AuthzUploadMiddleware refuses an upload whose file provider is scoped and published neither in root nor in its container', async () => {
    names.push('mw-scoped-raw');
    const scoped = await unpublishedScoped('mw-scoped', s.base('mw-scoped'));
    const original = { size: 1, filepath: '', originalFilename: 'a.png', newFilename: 'a.png', mimetype: 'image/png', hashAlgorithm: false as const };
    const upload: IUploadedFile = { Size: 1, Name: 'a.png', BaseName: 'a.png', Type: 'image/png', Provider: scoped, OriginalFile: { ...original, toJSON: () => ({ ...original, mtime: null, length: 1 }), toString: () => 'a.png' } };
    const middleware = new AuthzUploadMiddleware({ container: s.child, service: async () => s.authz, principal: () => s.principal, log: { warn: () => undefined } });
    await expect(middleware.beforeUpload(upload)).to.be.rejectedWith(AuthzConfigError, MW_REFUSED);
    expect(s.authz.calls).to.deep.equal([]);
  });
});
