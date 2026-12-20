import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { QueryContext } from '@spinajs/orm';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';

import { SchemaTenantProvisioner } from '../../src/index.js';
import { bootPgSchemaApp, requirePostgres } from './support/pg.js';
import type { PgSchemaApp } from './support/pg.js';
import { DEPENDENTS, EXTENSION_DEPENDENTS, T1, dropCases } from './support/drop-cases.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const BUSY = { status: 'busy', hint: 'a session idle in a transaction shows in pg_stat_activity' };

class QuickLock extends SchemaTenantProvisioner {
  protected override readonly lockTimeoutMs = 500;
}

describe('dropping a tenant schema on PostgreSQL: what depends on it from outside', function () {
  this.timeout(120_000);
  const provisioner = new SchemaTenantProvisioner();
  let pg: PgSchemaApp;
  const sql = (text: string, context = QueryContext.Schema): Promise<unknown> => pg.base.executeOnDb(text, [], context);

  before(async function () {
    await requirePostgres(this);
    pg = await bootPgSchemaApp();
  });

  after(async () => {
    await pg?.dispose();
  });

  dropCases(() => pg, [...DEPENDENTS, ...EXTENSION_DEPENDENTS]);

  it('answers busy and drops nothing while another backend holds a table of the schema past the lock timeout', async () => {
    pg.orm.addConnection('holder', { ...pg.base.Options, Name: 'holder', DefaultConnection: false, Replicas: undefined, Options: { Schema: ['t_acme', 'public'] } });
    const holder = pg.orm.Connections.get('holder');
    if (!(holder instanceof PostgresOrmDriver)) throw new Error('no holder connection');
    try {
      await holder.transaction(async () => {
        await holder.executeOnDb('SELECT count(*) FROM t_acme.lcp_document', [], QueryContext.Select);
        expect(await new QuickLock().drop(pg.base, 't_acme', 'acme', T1)).to.deep.eq(BUSY);
      });
      expect(await provisioner.owner(pg.base, 't_acme')).to.deep.eq({ tenant: 'acme', token: T1, deleted: false });
      expect(await sql('SELECT title FROM t_acme.lcp_document', QueryContext.Select)).to.deep.eq([{ title: 'acme contract' }]);
      expect(await new QuickLock().drop(pg.base, 't_acme', 'acme', T1)).to.deep.eq({ status: 'dropped' });
    } finally {
      await pg.orm.removeConnection('holder');
    }
  });

  // LOCK TABLE cannot take a sequence, so this holder passes the LOCK and makes the DROP itself wait.
  it('answers busy and drops nothing while another backend holds only a sequence of the schema', async () => {
    await sql('CREATE SEQUENCE t_acme.counter');
    pg.orm.addConnection('holder', { ...pg.base.Options, Name: 'holder', DefaultConnection: false, Replicas: undefined, Options: { Schema: ['t_acme', 'public'] } });
    const holder = pg.orm.Connections.get('holder');
    if (!(holder instanceof PostgresOrmDriver)) throw new Error('no holder connection');
    try {
      await holder.transaction(async () => {
        await holder.executeOnDb(`SELECT nextval('t_acme.counter')`, [], QueryContext.Select);
        expect(await new QuickLock().drop(pg.base, 't_acme', 'acme', T1)).to.deep.eq(BUSY);
      });
      expect(await provisioner.owner(pg.base, 't_acme')).to.deep.eq({ tenant: 'acme', token: T1, deleted: false });
      expect(await sql('SELECT title FROM t_acme.lcp_document', QueryContext.Select)).to.deep.eq([{ title: 'acme contract' }]);
    } finally {
      await pg.orm.removeConnection('holder');
    }
  });
});
