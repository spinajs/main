import * as chai from 'chai';
import 'mocha';

import { AuthorizationModel, ChangeBus } from '@spinajs/authz';
import type { AuthzService, Principal } from '@spinajs/authz';
import { FakeRbacModel, RecordingChangeBus, testHost, userPrincipal } from '@spinajs/authz-testing';
import type { ModelBase } from '@spinajs/orm';

import { AccessResource, Parent } from '../../src/index.js';
import { createAncestorTable, dropAncestorTable } from '../support/ancestors.js';
import { TestDb } from '../support/db.js';
import type { Dialect } from '../support/db.js';

const expect = chai.expect;

type M = typeof ModelBase & { insert(v: object | object[]): Promise<unknown>; destroy(pk: unknown): Promise<unknown> };

const ticks = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

const member = userPrincipal('member');
const regional = userPrincipal('regional');

describe('decisions at a resource of a partial type', function () {
  this.timeout(60000);
  let db: TestDb;
  let pg = false;
  const undo: (() => void)[] = [];

  const setConfig = (path: string[], value: unknown) => {
    const config = testHost.config();
    const prev = config.get<unknown>(path);
    config.set(path, value);
    undo.push(() => (prev === undefined ? config.unset(path) : config.set(path, prev)));
  };

  before(async () => {
    pg = await TestDb.postgresReachable();
    db = await TestDb.open({ postgres: pg });
  });

  after(async () => {
    await db?.close();
  });

  for (const dialect of ['sqlite', 'postgres'] as const satisfies readonly Dialect[]) {
    describe(dialect, () => {
      let service: AuthzService;
      let Placement: M;
      let Contract: M;

      const can = async (principal: Principal, permission: string, type: string, id: string) => (await service.check({ principal, permission, resource: { type, id } })).allowed;
      const answers = async (principal: Principal) => [await can(principal, 'tenant:enter', 'tenant', 'acme'), await can(principal, 'contract:read', 'contract', 'c1')];

      before(function () {
        if (dialect === 'postgres' && !pg) this.skip();
      });

      beforeEach(async () => {
        const model = new FakeRbacModel({
          roles: { member: ['tenant:enter', 'contract:read'] },
          assignments: [
            { subject: { type: member.type, id: member.id }, role: 'member', scope: { type: 'tenant', id: 'acme' } },
            { subject: { type: regional.type, id: regional.id }, role: 'member', scope: { type: 'region', id: 'eu' } },
          ],
        });
        undo.push(testHost.registerInRoot(ChangeBus, testHost.instance(new RecordingChangeBus())));
        undo.push(testHost.registerInRoot(AuthorizationModel, testHost.named('rbac', testHost.instance(model))));
        setConfig(['authz', 'permissions'], { 'tenant:enter': { types: ['tenant'] }, 'contract:read': { types: ['contract'] } });
        setConfig(['authz', 'models'], ['rbac']);
        setConfig(['authz', 'combine'], { default: { algorithm: 'deny-overrides', models: ['rbac'] } });
        await createAncestorTable(db, dialect);
        Placement = (await db.define({ name: 'Placement', columns: { region_id: 'TEXT' }, decorate: (c, p) => { AccessResource('tenant', { partial: true })(c); Parent('region')(p, 'region_id'); } }, dialect)) as M;
        Contract = (await db.define({ name: 'Contract', columns: { tenant_id: 'TEXT' }, decorate: (c, p) => { AccessResource('contract')(c); Parent('tenant')(p, 'tenant_id'); } }, dialect)) as M;
        service = await (await testHost.domains()).service('root');
        await Contract.insert({ id: 'c1', tenant_id: 'acme' });
      });

      // Not resetHost: it would also empty the config TestDb put its connections in.
      afterEach(async () => {
        for (const fn of undo.splice(0).reverse()) fn();
        await testHost.resetRoot();
        await db.clear();
        await dropAncestorTable(db, dialect);
      });

      it('a grant at the resource holds without a row, with one and after its delete; a grant at the parent only while the row stands', async () => {
        expect(await answers(member)).to.deep.equal([true, true]);
        expect(await answers(regional)).to.deep.equal([false, false]);

        await Placement.insert({ id: 'acme', region_id: 'eu' });
        await ticks();
        expect(await answers(member)).to.deep.equal([true, true]);
        expect(await answers(regional), 'the denials cached before the first row are dropped').to.deep.equal([true, true]);

        await Placement.destroy('acme');
        await ticks();
        expect(await answers(member)).to.deep.equal([true, true]);
        expect(await answers(regional)).to.deep.equal([false, false]);
      });
    });
  }
});
