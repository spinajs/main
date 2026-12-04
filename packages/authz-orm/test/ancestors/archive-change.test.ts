import * as chai from 'chai';
import 'mocha';

import { AuthorizationModel, ChangeBus } from '@spinajs/authz';
import type { AuthzChange, AuthzService, DecisionRequest, EvaluationContext, Vote } from '@spinajs/authz';
import { FakeRbacModel, RecordingChangeBus, testHost, userPrincipal } from '@spinajs/authz-testing';
import { Archived, SoftDelete } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';

import { AccessResource } from '../../src/index.js';
import { createAncestorTable, dropAncestorTable } from '../support/ancestors.js';
import { TestDb } from '../support/db.js';

const expect = chai.expect;

type M = typeof ModelBase & {
  insert(v: object | object[]): Promise<unknown>;
  update(v: object): { where(...a: unknown[]): Promise<unknown> };
  destroy(id: unknown): Promise<unknown>;
  query(): { where(...a: unknown[]): { first(): Promise<ModelBase | undefined> } };
};

const ticks = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Counts the votes it was asked for, so a test can tell a cached decision from a new one. */
class CountingRbac extends FakeRbacModel {
  evaluations = 0;

  evaluate(req: DecisionRequest, ctx: EvaluationContext): Vote | Promise<Vote> {
    this.evaluations++;
    return super.evaluate(req, ctx);
  }
}

const alice = userPrincipal('alice');
const ARCHIVED_AT = '2026-11-26T00:00:00.000Z';

describe('an archive and an unarchive of a resource', function () {
  this.timeout(60000);
  let db: TestDb;
  let service: AuthzService;
  let model: CountingRbac;
  let Note: M;
  const published: AuthzChange[] = [];
  const undo: (() => void)[] = [];

  const setConfig = (path: string[], value: unknown) => {
    const config = testHost.config();
    const prev = config.get<unknown>(path);
    config.set(path, value);
    undo.push(() => (prev === undefined ? config.unset(path) : config.set(path, prev)));
  };

  const canRead = async (id: string) => (await service.check({ principal: alice, permission: 'note:read', resource: { type: 'note', id } })).allowed;

  before(async () => {
    // A file run before this one may leave the root domain booted, and a booted domain refuses the types defined below.
    await testHost.resetRoot();
    db = await TestDb.open();
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    const bus = new RecordingChangeBus();
    model = new CountingRbac({ roles: { viewer: ['note:read'] }, assignments: [{ subject: { type: alice.type, id: alice.id }, role: 'viewer', scope: { type: 'note', id: 'n1' } }] });
    published.length = 0;
    undo.push(testHost.registerInRoot(ChangeBus, testHost.instance(bus)));
    undo.push(testHost.registerInRoot(AuthorizationModel, testHost.named('rbac', testHost.instance(model))));
    setConfig(['authz', 'permissions'], { 'note:read': { types: ['note'] } });
    setConfig(['authz', 'models'], ['rbac']);
    setConfig(['authz', 'combine'], { default: { algorithm: 'deny-overrides', models: ['rbac'] } });
    await createAncestorTable(db, 'sqlite');
    Note = (await db.define({
      name: 'Note',
      columns: { title: 'TEXT', deleted_at: 'TEXT', archived_at: 'TEXT' },
      decorate: (c, proto) => {
        AccessResource('note')(c);
        (SoftDelete() as PropertyDecorator)(proto, 'deleted_at');
        (Archived() as PropertyDecorator)(proto, 'archived_at');
      },
    })) as M;
    service = await (await testHost.domains()).service('root');
    bus.subscribe((change) => published.push(change));
    await Note.insert([{ id: 'n1', title: 'a' }, { id: 'n2', title: 'b' }]);
  });

  // Not resetHost: it would also empty the config TestDb put its connections in.
  afterEach(async () => {
    for (const fn of undo.splice(0).reverse()) fn();
    await testHost.resetRoot();
    await db.clear();
    await dropAncestorTable(db, 'sqlite');
  });

  it('drops the cached allow once the archive commits', async () => {
    expect(await canRead('n1')).to.equal(true);
    expect(await canRead('n1')).to.equal(true);
    expect(model.evaluations, 'the second check is answered from the decision cache').to.equal(1);

    await Note.update({ archived_at: ARCHIVED_AT }).where('id', 'n1');
    await ticks();

    expect(published.map((p) => p.tags)).to.deep.equal([['scope:note:n1']]);
    expect(await canRead('n1'), 'an archived row is gone for authz').to.equal(false);
  });

  it('drops the cached deny once the unarchive commits', async () => {
    await Note.update({ archived_at: ARCHIVED_AT }).where('id', 'n1');
    await ticks();
    expect(await canRead('n1')).to.equal(false);
    expect(await canRead('n1')).to.equal(false);
    published.length = 0;

    await Note.update({ archived_at: null }).where('id', 'n1');
    await ticks();

    expect(published.map((p) => p.tags)).to.deep.equal([['scope:note:n1']]);
    expect(await canRead('n1')).to.equal(true);
  });

  it("publishes the row a model's archive() hides", async () => {
    const row = await Note.query().where('id', 'n1').first();
    await (row as ModelBase & { archive(): Promise<void> }).archive();
    await ticks();

    expect(published.map((p) => p.tags)).to.deep.equal([['scope:note:n1']]);
  });

  it('publishes nothing when a soft-deleted row is archived: authz did not find it before either', async () => {
    await Note.destroy('n2');
    await ticks();
    published.length = 0;

    await Note.update({ archived_at: ARCHIVED_AT }).where('id', 'n2');
    await ticks();

    expect(published).to.deep.equal([]);
  });
});
