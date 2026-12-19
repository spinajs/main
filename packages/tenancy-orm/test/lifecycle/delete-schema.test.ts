import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { ResourceDuplicated } from '@spinajs/exceptions';
import { QueryContext } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { TenantDataPart, runInTenant } from '@spinajs/tenancy';

import { SchemaTenantProvisioner, TenantDeletionStopped, TenantLifecycle, TenantLifecycleEvents, TenantModel, TenantProvisioner } from '../../src/index.js';
import type { TenantSchemaDrop } from '../../src/index.js';
import { requireRow } from '../../src/lifecycle/record.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { RecordedEvents } from './support/events.js';
import { bootSchemaApp, tablesOf } from './support/schema-app.js';
import type { SchemaApp } from './support/schema-app.js';
import { LcpDocument, LcpMember } from './support/schema-models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

class Stop extends TenantDataPart {
  public static failures = 0;
  public readonly name = 'stop';
  public readonly order = 50;
  public readonly module = 'test:stop';

  public purge(): Promise<void> {
    if (Stop.failures === 0) return Promise.resolve();
    Stop.failures -= 1;
    return Promise.reject(new Error('the part stopped'));
  }
}

/** Answers a drop with `next` while it is set, without asking the driver. */
class AnsweringProvisioner extends SchemaTenantProvisioner {
  public static next: TenantSchemaDrop | undefined;

  public override drop(driver: OrmDriver, schema: string, tenant: string, token: string): Promise<TenantSchemaDrop> {
    return AnsweringProvisioner.next === undefined ? super.drop(driver, schema, tenant, token) : Promise.resolve(AnsweringProvisioner.next);
  }
}

describe('deleting a schema-mode tenant', function () {
  this.timeout(120_000);
  let placed: SchemaApp;
  let lifecycle: TenantLifecycle;

  before(async () => {
    placed = await bootSchemaApp({}, (c) => {
      c.register(Stop).as(TenantDataPart);
      c.register(RecordedEvents).as(TenantLifecycleEvents);
      c.register(AnsweringProvisioner).as(TenantProvisioner);
    });
    lifecycle = await placed.app.resolve(TenantLifecycle);
  });

  after(async () => {
    await placed?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
    Stop.failures = 0;
    AnsweringProvisioner.next = undefined;
    RecordedEvents.clear();
  });

  // The PGlite instance is shared by every suite of the process.
  afterEach(async () => {
    for (const schema of ['t_acme', 't_globex']) await placed.base.executeOnDb(`DROP SCHEMA IF EXISTS ${schema} CASCADE`, [], QueryContext.Schema);
  });

  it('drops the schema, deletes the rows of the row-mode tables and closes the connections', async () => {
    for (const id of ['acme', 'globex']) {
      await lifecycle.provision({ id, slug: id, name: id });
      await runInTenant(id, async () => {
        await LcpDocument.insert({ Id: 1, title: `${id} contract` });
        await LcpMember.insert({ name: `${id} member` });
      });
    }
    expect(placed.orm.Connections.has('lcp@acme')).to.eq(true);

    await lifecycle.suspend('acme', 'contract ended');
    await lifecycle.delete('acme', { reason: 'contract ended' });

    // the tombstone: a view that refuses every statement for every relation the schema held, and no data
    expect(await tablesOf(placed.base, 't_acme')).to.include('lcp_document');
    await expect(placed.base.executeOnDb('SELECT * FROM t_acme.lcp_document', [], QueryContext.Select)).to.be.rejectedWith(Error, 'tenant acme was deleted');
    expect(placed.orm.Connections.has('lcp@acme')).to.eq(false);
    expect((await requireRow('acme')).state).to.eq('deleted');
    expect(await runInTenant('globex', async () => [(await LcpDocument.all()).length, (await LcpMember.all()).length])).to.deep.eq([1, 1]);
    const members = await placed.base.executeOnDb('SELECT tenant_id FROM lcp_member ORDER BY tenant_id', [], QueryContext.Select);
    expect(members).to.deep.eq([{ tenant_id: 'globex' }]);
  });

  it('a connection another process still holds fails after the drop, and never reaches the shared table of that name (READ-I-4)', async () => {
    await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme' });
    await runInTenant('acme', () => LcpDocument.insert({ Id: 1, title: 'acme contract' }));
    // The dangerous case: the shared schema has a table named like the placed one.
    await placed.base.executeOnDb(`CREATE TABLE lcp_document ("Id" int, title varchar(64))`, [], QueryContext.Schema);
    await placed.base.executeOnDb(`INSERT INTO lcp_document ("Id", title) VALUES (7, 'shared row')`, [], QueryContext.Insert);
    // What a process that did not hear the bus still holds: a connection whose path is the tenant schema, then the shared one.
    const extra: unknown = placed.base.Options.Options;
    const shared = extra !== null && typeof extra === 'object' && 'Schema' in extra ? String(extra.Schema) : 'public';
    placed.orm.addConnection('holder', { ...placed.base.Options, Name: 'holder', DefaultConnection: false, Replicas: undefined, Options: { ...(extra !== null && typeof extra === 'object' ? extra : {}), Schema: ['t_acme', shared] } });
    const holder = placed.orm.Connections.get('holder');
    if (holder === undefined) throw new Error('no holder connection');
    try {
      expect(await holder.schema().raw('SELECT title FROM lcp_document')).to.deep.eq([{ title: 'acme contract' }]);

      await lifecycle.suspend('acme', 'contract ended');
      await lifecycle.delete('acme', { reason: 'contract ended' });

      // The tombstone keeps no columns of the table, so the statement names none.
      await expect(holder.schema().raw('SELECT * FROM lcp_document')).to.be.rejectedWith(Error, 'tenant acme was deleted');
      await expect(holder.schema().raw(`INSERT INTO lcp_document ("Id", title) VALUES (8, 'late')`)).to.be.rejected;
      expect(await placed.base.executeOnDb('SELECT title FROM lcp_document', [], QueryContext.Select)).to.deep.eq([{ title: 'shared row' }]);
    } finally {
      await placed.orm.removeConnection('holder');
      await placed.base.executeOnDb('DROP TABLE lcp_document', [], QueryContext.Schema);
    }
  });

  it('a row of the same id written again past the lifecycle neither adopts nor drops the schema of the first one, and its deletion says so (READ-H-6, READ-H2-2)', async () => {
    await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme' });
    await runInTenant('acme', () => LcpDocument.insert({ Id: 1, title: 'first acme' }));
    await lifecycle.suspend('acme', 'test');
    // the first deletion stopped half way: a part failed before the schema step
    Stop.failures = 1;
    await expect(lifecycle.delete('acme', { reason: 'first' })).to.be.rejectedWith(Error, 'the part stopped');
    expect((await requireRow('acme')).state).to.eq('deleting');

    // the row is removed by hand, and acme is created again
    await TenantModel.destroy().where('id', 'acme');
    await expect(lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme' })).to.be.rejectedWith(ResourceDuplicated, 'the schema "t_acme" exists on connection lcp');
    expect(await TenantModel.where('id', 'acme').first()).to.eq(undefined);

    // a row written past provision() (an import) with the same id and placement: its deletion stops at the schema it may not drop
    await seedTenant({ id: 'acme', state: 'suspended', placement: { kind: 'schema', schema: 't_acme' } });
    // PostgreSQL's own statement reads like the one tenancy used to write; a stub shows the stop prints the driver's.
    const schemaOf = placed.base.schema.bind(placed.base);
    placed.base.schema = () => Object.assign(schemaOf(), { schemaCommentStatement: (schema: string, comment: string): string => `MARK ${schema} WITH ${comment}` });
    const stopped: unknown = await lifecycle
      .delete('acme', { reason: 'imported row' })
      .then(
        () => undefined,
        (err: unknown) => err,
      )
      .finally(() => Reflect.deleteProperty(placed.base, 'schema'));
    expect(stopped).to.be.instanceOf(TenantDeletionStopped).and.include({ step: 'schema' });
    expect(stopped).to.have.property('message').that.includes('carries the mark of lcp: another row of this tenant id');
    expect(stopped).to.have.property('message').that.includes(`mark it for this row: MARK t_acme WITH spinajs:tenant:acme:${(await requireRow('acme')).lifecycleRecord().schemaToken ?? ''};`);
    expect((await requireRow('acme')).state).to.eq('deleting');
    expect(await new SchemaTenantProvisioner().owner(placed.base, 't_acme')).to.include({ tenant: 'acme', deleted: false });
    expect(await placed.base.executeOnDb('SELECT title FROM t_acme.lcp_document', [], QueryContext.Select)).to.deep.eq([{ title: 'first acme' }]);

    // the operator finds it is this tenant's data, and marks the schema for this row as the stop says
    const token = (await requireRow('acme')).lifecycleRecord().schemaToken ?? '';
    await placed.base.executeOnDb(`COMMENT ON SCHEMA t_acme IS 'spinajs:tenant:acme:${token}'`, [], QueryContext.Schema);
    await lifecycle.delete('acme', { reason: 'imported row' });
    expect((await requireRow('acme')).state).to.eq('deleted');
    expect(await new SchemaTenantProvisioner().owner(placed.base, 't_acme')).to.include({ tenant: 'acme', deleted: true });
  });

  it('stops at a schema whose relations stay held, with the hint of the driver that answered busy', async () => {
    await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme' });
    await lifecycle.suspend('acme', 'test');
    AnsweringProvisioner.next = { status: 'busy', hint: 'where this database shows it' };

    const stopped: unknown = await lifecycle.delete('acme', { reason: 'busy' }).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(stopped).to.be.instanceOf(TenantDeletionStopped).and.deep.include({ tenant: 'acme', step: 'schema', objects: ['lcp'] });
    expect(stopped).to.have.property('message').that.matches(/on lcp, so the drop did not get its lock in time .*; run the deletion again once that work ended \(where this database shows it\)$/);
    expect((await requireRow('acme')).state).to.eq('deleting');

    AnsweringProvisioner.next = { status: 'busy' };
    const bare: unknown = await lifecycle.delete('acme', { reason: 'busy' }).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(bare).to.have.property('message').that.matches(/run the deletion again once that work ended$/);

    AnsweringProvisioner.next = undefined;
    await lifecycle.delete('acme', { reason: 'busy' });
    expect((await requireRow('acme')).state).to.eq('deleted');
  });

  it('stops at a schema without a tenant mark, records where it stopped and drops nothing', async () => {
    await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme' });
    await runInTenant('acme', () => LcpDocument.insert({ Id: 1, title: 'acme contract' }));
    await lifecycle.suspend('acme', 'contract ended');
    await placed.base.executeOnDb('COMMENT ON SCHEMA t_acme IS NULL', [], QueryContext.Schema);

    const stopped: unknown = await lifecycle.delete('acme', { reason: 'contract ended' }).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(stopped).to.be.instanceOf(TenantDeletionStopped).and.deep.include({ tenant: 'acme', step: 'schema', objects: ['lcp'] });
    const token = (await requireRow('acme')).lifecycleRecord().schemaToken ?? '';
    const markIt = placed.base.schema().schemaCommentStatement('t_acme', `spinajs:tenant:acme:${token}`);
    expect(stopped).to.have.property('message').that.includes('carries no tenant mark').and.includes('it holds lcp_document').and.includes(markIt);
    const failed = RecordedEvents.events.find((e) => e.action === 'tenant.delete' && e.outcome === 'failed');
    expect(failed?.data).to.deep.include({ stopped: { step: 'schema', objects: ['lcp'] } });
    expect((await requireRow('acme')).state).to.eq('deleting');
    expect(await placed.base.executeOnDb('SELECT title FROM t_acme.lcp_document', [], QueryContext.Select)).to.deep.eq([{ title: 'acme contract' }]);

    await placed.base.executeOnDb(markIt, [], QueryContext.Schema);
    await lifecycle.delete('acme', { reason: 'contract ended' });
    expect((await requireRow('acme')).state).to.eq('deleted');
  });
});
