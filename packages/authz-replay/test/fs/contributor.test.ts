import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { FS_ACL_CONNECTION, FS_ACL_TABLE, FS_ANCESTRY, FsAclRecord, OrmFileAclStore } from '@spinajs/authz-fs';
import { StoreUnreadable, TupleSourceGap } from '@spinajs/authz-ir';
import type { ReplayChange } from '@spinajs/authz-ir';
import { roleRelation } from '@spinajs/authz-rbac';
import { DI } from '@spinajs/di';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { HistoryCoverage } from '@spinajs/orm-history';
import { useTestApp } from '@spinajs/testing';

import { RowContributors } from '../../src/index.js';
import { FsAclRowContributor } from '../../src/fs/index.js';
import { TEST_CONFIG } from '../support/db.js';

const ALICE = { type: 'user', id: 'alice' };
const Q3 = { type: 'file', id: 'uploads:reports/q3.pdf' };
const rejection = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (e: unknown) => e);

const config = {
  ...TEST_CONFIG,
  db: { ...TEST_CONFIG.db, Aliases: { ...TEST_CONFIG.db.Aliases, [FS_ACL_CONNECTION]: 'sqlite' } },
  authz: { fsAcl: { connection: 'sqlite' } },
};

const image = (path: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'r1', fs: 'uploads', path, path_hash: 'h', subject_key: 'user:alice', relation: 'viewer', expires_at: null, granted_by: null, created_at: '2026-11-17T11:00:00.000Z', ...over,
});

const changeOf = (payload: unknown, before: unknown): ReplayChange => ({ seq: 4, at: new Date('2026-11-17T12:00:00.000Z'), kind: 'acl', op: 'put', key: 'r1', payload, before, traceId: null });

describe('FsAclRowContributor', function () {
  this.timeout(180_000);
  const app = useTestApp(() => ({ config }));
  let store: OrmFileAclStore;

  beforeEach(async () => {
    await migrateTestDatabase(app().container);
    await DI.resolve(HistoryCoverage).record([FsAclRecord]);
    store = new OrmFileAclStore();
  });

  it('is the acl row part over fs_acl and serves the resolver relations of fs types it knows', () => {
    expect(DI.getRegisteredTypes(RowContributors)).to.include(FsAclRowContributor);
    const c = new FsAclRowContributor();
    const served = [
      c.serves({ kind: 'resolver', type: 'file', relation: 'viewer' }),
      c.serves({ kind: 'resolver', type: 'fs', relation: 'owner' }),
      c.serves({ kind: 'resolver', type: 'file', relation: 'approver' }),
      c.serves({ kind: 'resolver', type: 'invoice', relation: 'viewer' }),
      c.serves({ kind: 'tuples', store: FS_ACL_TABLE }),
    ];
    expect([c.kind, c.layout.entities(), c.layout.keyOf(FS_ACL_TABLE, 'r1'), served]).to.deep.equal(['acl', [FS_ACL_TABLE], 'r1', [true, true, false, false, false]]);
  });

  it('reads the rows of the path, of its parent directories and of the root, of the relation asked', async () => {
    await store.grant({ fs: 'uploads', path: '', subject: { type: 'user', id: '*' }, relation: 'viewer' });
    await store.grant({ fs: 'uploads', path: 'reports', subject: ALICE, relation: 'viewer' });
    await store.grant({ fs: 'uploads', path: 'reports/q3.pdf', subject: { set: { role: 'member', scope: { type: 'team', id: 't7' } } }, relation: 'viewer' });
    await store.grant({ fs: 'uploads', path: 'other', subject: ALICE, relation: 'viewer' });
    await store.grant({ fs: 'uploads', path: 'reports', subject: ALICE, relation: 'editor' });
    await store.grant({ fs: 'archive', path: 'reports', subject: ALICE, relation: 'viewer' });
    const items = await new FsAclRowContributor().current(Q3, 'viewer');
    expect(items.map((i) => i.subject)).to.have.deep.members([{ type: 'user', id: '*' }, ALICE, { type: 'team', id: 't7', relation: roleRelation('member') }]);
    expect(await new FsAclRowContributor().current({ type: 'file', id: 'not a ref' }, 'viewer')).to.deep.equal([]);
  });

  it('decodes a change into the paths of its row, which cover what is under them', () => {
    const c = new FsAclRowContributor();
    const [reports] = c.edges(changeOf(image('reports'), null));
    expect([reports.key, reports.object, reports.relation, reports.subject]).to.deep.equal(['r1', { type: 'dir', id: 'uploads:reports' }, 'viewer', ALICE]);
    const [archive] = c.edges(changeOf(null, image('archive')));
    expect([c.covers(reports, Q3), c.covers(archive, Q3), c.covers(reports, { type: 'file', id: 'other:reports/q3.pdf' })]).to.deep.equal([true, false, false]);
    expect(c.covers(c.edges(changeOf(image(''), null))[0], Q3)).to.equal(true);
    expect(c.edges(changeOf(image('reports', { expires_at: '2027-01-01T00:00:00.000Z' }), image('reports')))).to.have.length(1);
    expect(c.edges(changeOf(image('archive'), image('reports'))).map((e) => e.object)).to.deep.equal([{ type: 'dir', id: 'uploads:archive' }, { type: 'dir', id: 'uploads:reports' }]);
    expect(c.edges(changeOf(image('reports', { fs: 'archive' }), image('reports'))).map((e) => e.object)).to.deep.equal([{ type: 'dir', id: 'archive:reports' }, { type: 'dir', id: 'uploads:reports' }]);
    expect(c.edges(changeOf(image('reports', { relation: 'editor' }), image('reports'))).map((e) => e.relation)).to.deep.equal(['editor', 'viewer']);
    expect(() => c.edges(changeOf({ id: 'r1' }, null))).to.throw(StoreUnreadable, /acl change seq 4 holds an image that is no file ACL row/);
    expect(() => c.edges(changeOf(image('reports'), { path: 'other' }))).to.throw(StoreUnreadable, /no file ACL row/);
  });

  it('places an image on a read whose path chain holds it, and reads the rows of a directory ref', async () => {
    const c = new FsAclRowContributor();
    const T = new Date('2026-11-17T12:00:00.000Z');
    const on = (img: unknown, relation = 'viewer'): unknown => c.subjectAt(img, T, { object: Q3, relation });
    expect([on(image('reports')), on(image('')), on(image('archive')), on(image('reports'), 'editor'), on(image('reports', { fs: 'archive' })), c.subjectAt(image('archive'), T)]).to.deep.equal([ALICE, ALICE, undefined, undefined, undefined, ALICE]);
    expect([on(image('rep')), on(image('reports/q3')), on(image('reports/q3.pdf/x'))]).to.deep.equal([undefined, undefined, undefined]);
    expect(() => on({ id: 'r1' })).to.throw(StoreUnreadable);
    await store.grant({ fs: 'uploads', path: 'other', subject: ALICE, relation: 'viewer' });
    expect((await c.current({ type: 'dir', id: 'uploads:other' }, 'viewer')).map((i) => i.subject)).to.deep.equal([ALICE]);
  });

  it('judges a row live at T on expires_at, and reads an image it cannot decode as unreadable', () => {
    const c = new FsAclRowContributor();
    const T = new Date('2026-11-17T12:00:00.000Z');
    expect(c.subjectAt(image('reports', { expires_at: '2026-11-17T12:00:00.001Z' }), T)).to.deep.equal(ALICE);
    expect(c.subjectAt(image('reports', { expires_at: '2026-11-17T12:00:00.000Z' }), T)).to.equal(undefined);
    expect(c.subjectAt(image('reports', { subject_key: 'user:*' }), T)).to.deep.equal({ type: 'user', id: '*' });
    expect(() => c.subjectAt(image('reports', { expires_at: 'soon' }), T)).to.throw(StoreUnreadable);
    expect(() => c.subjectAt(image('reports', { subject_key: 'not a key' }), T)).to.throw(StoreUnreadable);
    const { expires_at: _masked, ...withoutExpiry } = image('reports');
    expect(() => c.subjectAt(withoutExpiry, T)).to.throw(StoreUnreadable);
  });

  it('answers a reverse read as a gap: a row holds on paths no row lists', async () => {
    expect(await rejection(new FsAclRowContributor().currentReverse(ALICE, 'viewer', 'file'))).to.be.instanceOf(TupleSourceGap);
  });
});

describe('FsAclRowContributor: the parents of fs refs', () => {
  const c = new FsAclRowContributor();
  const PARENT = { kind: 'ancestor', via: FS_ANCESTRY } as const;

  it('serves the parent authz-fs declares and derives it from the path, nearest step first', () => {
    expect([c.serves(PARENT), c.serves({ kind: 'ancestor', via: 'orm' }), c.serves({ kind: 'ancestor', via: '$global' })]).to.deep.equal([true, false, false]);
    expect(c.derived({ type: 'file', id: 'uploads:reports/2026/q3.pdf' }, 'parent', PARENT)).to.deep.equal([{ type: 'dir', id: 'uploads:reports/2026' }]);
    expect(c.derived({ type: 'dir', id: 'uploads:reports' }, 'parent', PARENT)).to.deep.equal([{ type: 'fs', id: 'uploads' }]);
    expect(c.derived({ type: 'file', id: 'uploads:a.txt' }, 'parent', PARENT)).to.deep.equal([{ type: 'fs', id: 'uploads' }]);
    expect(c.derived({ type: 'file', id: 'uploads:reports/q3.pdf' }, 'viewer', { kind: 'resolver', type: 'file', relation: 'viewer' })).to.equal(undefined);
  });

  it('refuses a ref that is no file or directory in the form fsRef builds', () => {
    expect(() => c.derived({ type: 'file', id: 'no fs name' }, 'parent', PARENT)).to.throw(StoreUnreadable, /not a file or directory ref/);
    expect(() => c.derived({ type: 'fs', id: 'uploads' }, 'parent', PARENT)).to.throw(StoreUnreadable, /not a file or directory ref/);
  });
});
