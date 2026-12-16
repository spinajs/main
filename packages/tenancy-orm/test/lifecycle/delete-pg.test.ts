import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { QueryContext } from '@spinajs/orm';
import { runInTenant } from '@spinajs/tenancy';

import { SchemaTenantProvisioner, TenantDeletionStopped, TenantLifecycle, TenantLifecycleEvents, TenantProvisioner } from '../../src/index.js';
import { requireRow } from '../../src/lifecycle/record.js';
import { clearTenants } from '../support/tenants.js';
import { RecordedEvents } from './support/events.js';
import { bootPgSchemaApp, requirePostgres } from './support/pg.js';
import type { PgSchemaApp } from './support/pg.js';
import { LcpDocument } from './support/schema-models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** The drop waits half a second for its lock, so the busy case does not take the default 30 s. */
class QuickLock extends SchemaTenantProvisioner {
  protected override readonly lockTimeoutMs = 500;
}

describe('deleting a schema-mode tenant on PostgreSQL', function () {
  this.timeout(120_000);
  let pg: PgSchemaApp;
  let lifecycle: TenantLifecycle;
  const sql = (text: string, context = QueryContext.Schema): Promise<unknown> => pg.base.executeOnDb(text, [], context);
  const deletions = (): string[] => RecordedEvents.events.filter((e) => e.action === 'tenant.delete').map((e) => e.outcome);

  before(async function () {
    await requirePostgres(this);
    pg = await bootPgSchemaApp({}, (c) => {
      c.register(RecordedEvents).as(TenantLifecycleEvents);
      c.register(QuickLock).as(TenantProvisioner);
    });
    lifecycle = await pg.app.resolve(TenantLifecycle);
  });

  after(async () => {
    await pg?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
    RecordedEvents.clear();
    await sql('DROP VIEW IF EXISTS public.acme_report');
    await sql('DROP TABLE IF EXISTS public.lcp_document');
    await sql('DROP TABLE IF EXISTS public.acme_docs');
    await sql('DROP SCHEMA IF EXISTS t_acme CASCADE');
  });

  // No list of kinds names text search objects; a deletion over such a list would drop the index.
  it('stops at a shared index over a text search configuration of the schema, a kind no list names, and keeps the index', async () => {
    await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme' });
    await sql('CREATE TEXT SEARCH CONFIGURATION t_acme.fts (COPY = pg_catalog.simple)');
    await sql('CREATE TABLE public.acme_docs (body text)');
    await sql(`CREATE INDEX acme_docs_fts ON public.acme_docs USING gin (to_tsvector('t_acme.fts'::regconfig, body))`);
    await lifecycle.suspend('acme', 'contract ended');

    const stopped: unknown = await lifecycle.delete('acme', { reason: 'contract ended' }).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(stopped).to.be.instanceOf(TenantDeletionStopped).and.include({ step: 'schema' });
    expect(stopped).to.have.property('message').that.includes('acme_docs_fts');
    expect(await sql(`SELECT count(*)::int AS n FROM pg_class WHERE relname = 'acme_docs_fts'`, QueryContext.Select)).to.deep.eq([{ n: 1 }]);
    expect((await requireRow('acme')).state).to.eq('deleting');
  });

  it('stops at schema while another backend holds a tenant table past the lock timeout, and finishes once it let go', async () => {
    await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme' });
    await runInTenant('acme', () => LcpDocument.insert({ Id: 1, title: 'acme contract' }));
    await lifecycle.suspend('acme', 'contract ended');
    pg.orm.addConnection('holder', { ...pg.base.Options, Name: 'holder', DefaultConnection: false, Replicas: undefined, Options: { Schema: ['t_acme', 'public'] } });
    const holder = pg.orm.Connections.get('holder');
    if (holder === undefined) throw new Error('no holder connection');
    try {
      const stopped: unknown = await holder.transaction(async (tx) => {
        await tx.schema().raw('SELECT count(*) FROM t_acme.lcp_document');
        return lifecycle.delete('acme', { reason: 'contract ended' }).then(
          () => undefined,
          (err: unknown) => err,
        );
      });
      expect(stopped).to.be.instanceOf(TenantDeletionStopped).and.include({ step: 'schema' });
      expect(stopped).to.have.property('message').that.includes('still holds a table of the schema "t_acme"');
      expect((await requireRow('acme')).state).to.eq('deleting');
      expect(await sql('SELECT title FROM t_acme.lcp_document', QueryContext.Select)).to.deep.eq([{ title: 'acme contract' }]);
    } finally {
      await pg.orm.removeConnection('holder');
    }
    await lifecycle.delete('acme', { reason: 'contract ended' });
    expect((await requireRow('acme')).state).to.eq('deleted');
  });

  it('stops at a shared view over the tenant schema, keeps the view and the data, and finishes once the view is gone (READ-H2-1)', async () => {
    await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme' });
    await runInTenant('acme', () => LcpDocument.insert({ Id: 1, title: 'acme contract' }));
    await sql('CREATE VIEW public.acme_report AS SELECT title FROM t_acme.lcp_document');
    await lifecycle.suspend('acme', 'contract ended');

    const stopped: unknown = await lifecycle.delete('acme', { reason: 'contract ended' }).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(stopped).to.be.instanceOf(TenantDeletionStopped).and.include({ step: 'schema' });
    expect(stopped).to.have.property('message').that.includes('acme_report');
    expect((await requireRow('acme')).state).to.eq('deleting');
    expect(await sql('SELECT title FROM public.acme_report', QueryContext.Select)).to.deep.eq([{ title: 'acme contract' }]);
    expect(deletions()).to.deep.eq(['attempt', 'failed']);
    expect(RecordedEvents.events.find((e) => e.action === 'tenant.delete' && e.outcome === 'failed')?.data).to.have.nested.property('stopped.step', 'schema');

    await sql('DROP VIEW public.acme_report');
    await lifecycle.delete('acme', { reason: 'contract ended' });
    expect((await requireRow('acme')).state).to.eq('deleted');
    expect(deletions()).to.deep.eq(['attempt', 'failed', 'attempt', 'ok']);
  });

  it('a connection of another backend fails on the tombstone after the drop, and never reaches the shared table of that name (READ-I-4)', async () => {
    await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme' });
    await runInTenant('acme', () => LcpDocument.insert({ Id: 1, title: 'acme contract' }));
    await sql('CREATE TABLE public.lcp_document ("Id" int, title varchar(64))');
    await sql(`INSERT INTO public.lcp_document ("Id", title) VALUES (7, 'shared row')`, QueryContext.Insert);
    // Its own pool: on PostgreSQL a backend of its own, which PGlite's one session cannot show.
    pg.orm.addConnection('holder', { ...pg.base.Options, Name: 'holder', DefaultConnection: false, Replicas: undefined, Options: { Schema: ['t_acme', 'public'] } });
    const holder = pg.orm.Connections.get('holder');
    if (holder === undefined) throw new Error('no holder connection');
    try {
      expect(await holder.schema().raw('SELECT title FROM lcp_document')).to.deep.eq([{ title: 'acme contract' }]);

      await lifecycle.suspend('acme', 'contract ended');
      await lifecycle.delete('acme', { reason: 'contract ended' });

      // The tombstone keeps no columns of the table, so the statement names none.
      await expect(holder.schema().raw('SELECT * FROM lcp_document')).to.be.rejectedWith(Error, 'tenant acme was deleted');
      await expect(holder.schema().raw(`INSERT INTO lcp_document ("Id", title) VALUES (8, 'late')`)).to.be.rejected;
      expect(await sql('SELECT title FROM public.lcp_document', QueryContext.Select)).to.deep.eq([{ title: 'shared row' }]);
    } finally {
      await pg.orm.removeConnection('holder');
    }
  });
});
