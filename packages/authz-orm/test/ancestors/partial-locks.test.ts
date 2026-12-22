import * as chai from 'chai';
import 'mocha';
import sinon from 'sinon';

import { SelectQueryBuilder } from '@spinajs/orm';
import type { ModelBase, OrmDriver } from '@spinajs/orm';

import { AUTHZ_RESOURCE_LOCK_TABLE } from '../../src/ancestors/index.js';
import { AccessResource, Parent } from '../../src/index.js';
import { ancestorLinks, createAncestorTable, dropAncestorTable } from '../support/ancestors.js';
import { TestDb } from '../support/db.js';

const expect = chai.expect;

type M = typeof ModelBase & { insert(v: object | object[]): Promise<unknown>; destroy(pk: unknown): Promise<unknown> };

// The order is what matters on MySQL, whose first plain read fixes the snapshot; PGlite runs the same locking path in process.
describe('locks of a deleted place of a partial type', function () {
  this.timeout(60000);
  let db: TestDb;

  before(async () => {
    db = await TestDb.open({ pglite: true });
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(() => createAncestorTable(db, 'pglite'));

  afterEach(async () => {
    sinon.restore();
    await db.clear();
    await dropAncestorTable(db, 'pglite');
  });

  it('locks the resource and everything below it before any plain read', async () => {
    const driver = db.driver('pglite');
    const Placement = (await db.define({ name: 'Placement', columns: { region_id: 'TEXT' }, decorate: (c, p) => { AccessResource('tenant', { partial: true })(c); Parent('region')(p, 'region_id'); } }, 'pglite')) as M;
    const Contract = (await db.define({ name: 'Contract', columns: { tenant_id: 'TEXT' }, decorate: (c, p) => { AccessResource('contract')(c); Parent('tenant')(p, 'tenant_id'); } }, 'pglite')) as M;
    await Placement.insert({ id: 'acme', region_id: 'eu' });
    await Contract.insert({ id: 'c1', tenant_id: 'acme' });

    const reads: string[] = [];
    const execute = driver.execute.bind(driver);
    sinon.stub(driver, 'execute').callsFake((...args: Parameters<OrmDriver['execute']>) => {
      const [query] = args;
      if (query instanceof SelectQueryBuilder) {
        const sql = JSON.stringify(query.toDB());
        const lock = /FOR UPDATE/i.test(sql) ? 'update' : /FOR SHARE/i.test(sql) ? 'share' : 'plain';
        reads.push(sql.includes(AUTHZ_RESOURCE_LOCK_TABLE) ? `lock rows ${lock}` : lock);
      }
      return execute(...args);
    });
    await Placement.destroy('acme');
    sinon.restore();

    const plain = reads.indexOf('plain');
    expect(plain, reads.join(', ')).to.be.greaterThan(-1);
    expect(reads.slice(0, plain).filter((r) => r === 'lock rows update'), reads.join(', ')).to.have.length(2);
    expect(reads.slice(plain), reads.join(', ')).to.not.include('lock rows update');
    expect(await ancestorLinks(driver)).to.deep.equal(['contract:c1>tenant:acme@1']);
  });
});
