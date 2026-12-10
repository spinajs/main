import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidOperation } from '@spinajs/exceptions';
import { ormConnection } from '@spinajs/orm';
import type { PgliteOrmDriver } from '@spinajs/orm-pglite';
import { TenantMismatch, TenantRequired, forEachTenant } from '@spinajs/tenancy';

import { refreshPlacedColumns } from '@spinajs/tenancy-orm';
import { bootPlacedApp, pgliteOf, rowsOn } from './support/pglite.js';
import type { PlacedApp } from './support/pglite.js';
import { PlacedInvoice, PlacedLine, RowAccount, SharedNote, SharedUser, declarePlaced, forgetPlaced, provisionSchema } from './support/placed-models.js';
import { everywhere, inTenant } from './support/scope.js';
import { seedTenant } from './support/tenants.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

describe('schema mode', function () {
  this.timeout(60_000);
  let placed: PlacedApp;

  const totalsIn = async (tenant: string): Promise<number[]> => (await inTenant(tenant, () => PlacedInvoice.where('Id', '>', 0).orderBy('Id'))).map((invoice) => invoice.Total);
  const usersNamed = (name: string): Promise<unknown> => rowsOn(placed.base, 'SELECT count(*)::int AS n FROM td5_users WHERE "Name" = $1', [name]);

  before(async () => {
    declarePlaced();
    placed = await bootPlacedApp();
    for (const [id, schema] of [
      ['acme', 't_acme'],
      ['globex', 't_globex'],
    ]) {
      await seedTenant({ id, placement: { kind: 'schema', schema } });
      await provisionSchema(placed.orm, placed.base, schema);
    }
    await refreshPlacedColumns('t_acme');

    await new SharedUser({ Id: 1, Name: 'ann' }).insert();
    await new SharedNote({ Id: 1, invoice_id: 10 }).insert();
    await everywhere(() => RowAccount.insert([new RowAccount({ Id: 1, tenant_id: 'acme' }), new RowAccount({ Id: 2, tenant_id: 'globex' })]));
    await inTenant('acme', () => new PlacedInvoice({ Id: 10, Total: 100, user_id: 1 }).insert());
    await inTenant('globex', () => new PlacedInvoice({ Id: 20, Total: 200, user_id: 1 }).insert());
  });

  after(async () => {
    await placed?.dispose();
    forgetPlaced();
  });

  it('gives every tenant its own table', async () => {
    expect(await totalsIn('acme')).to.deep.equal([100]);
    expect(await totalsIn('globex')).to.deep.equal([200]);
    expect(await rowsOn(placed.base, `SELECT table_schema AS s FROM information_schema.tables WHERE table_name = 'td5_invoices' ORDER BY 1`)).to.deep.equal([{ s: 't_acme' }, { s: 't_globex' }]);
  });

  it('joins a placed model to a shared table in one statement', async () => {
    const rows = await inTenant('acme', () => PlacedInvoice.query().populate('User').asRaw<Array<Record<string, unknown>>>());

    expect(rows).to.have.length(1);
    expect(JSON.stringify(rows[0])).to.include('ann');
  });

  it('joins a placed model to a shared row inside a tenant only, on that tenant table', async () => {
    const totalsOfNotes = async (): Promise<Array<number | undefined>> => (await SharedNote.query().populate('Invoice')).map((note) => note.Invoice.Value?.Total);

    expect(await inTenant('acme', totalsOfNotes)).to.deep.equal([100]);
    // globex's own table has no invoice 10: the left join finds nothing
    expect(await inTenant('globex', totalsOfNotes)).to.deep.equal([undefined]);
    await expect(totalsOfNotes()).to.be.rejectedWith(TenantRequired, 'is in schema mode');
    await expect(everywhere(totalsOfNotes)).to.be.rejectedWith(TenantRequired, 'forEachTenant()');
    expect(() => SharedNote.query().populate('Invoice').toDB()).to.not.throw();
  });

  it('commits a placed and a shared row in one transaction', async () => {
    await inTenant('acme', () =>
      PlacedInvoice.transaction(async () => {
        await new SharedUser({ Id: 2, Name: 'bob' }).insert();
        await new PlacedInvoice({ Id: 11, Total: 110, user_id: 2 }).insert();
      }),
    );

    expect(await totalsIn('acme')).to.deep.equal([100, 110]);
    expect(await usersNamed('bob')).to.deep.equal([{ n: 1 }]);
  });

  it('rolls a placed and a shared row back as a whole', async () => {
    const failing = inTenant('acme', () =>
      PlacedInvoice.transaction(async () => {
        await new SharedUser({ Id: 3, Name: 'eve' }).insert();
        await new PlacedInvoice({ Id: 12, Total: 120, user_id: 3 }).insert();
        throw new Error('boom');
      }),
    );

    await expect(failing).to.be.rejectedWith('boom');
    expect(await totalsIn('acme')).to.deep.equal([100, 110]);
    expect(await usersNamed('eve')).to.deep.equal([{ n: 0 }]);
  });

  it('prints a placed model with no tenant scope and refuses to run it', async () => {
    expect(() => PlacedInvoice.where('Id', 10).toDB()).to.not.throw();
    await expect(PlacedInvoice.where('Id', 10).first()).to.be.rejectedWith(TenantRequired, 'is in schema mode');
    await expect(everywhere(() => PlacedInvoice.where('Id', 10).first())).to.be.rejectedWith(TenantRequired, 'forEachTenant()');
  });

  it('refuses .acrossTenants() on a placed model', () => {
    expect(() => PlacedInvoice.query().acrossTenants('monthly report')).to.throw(InvalidOperation, 'visit every tenant with forEachTenant()');
  });

  it('refuses a statement built in one tenant and run in another, in none, or in all', async () => {
    // a builder is thenable: it is handed out inside an object so that leaving the scope does not run it
    const built = (): Promise<{ invoices: PromiseLike<unknown>; users: PromiseLike<unknown> }> => inTenant('acme', () => Promise.resolve({ invoices: PlacedInvoice.where('Id', 10), users: SharedUser.where('Id', 1) }));

    const inOther = await built();
    await expect(inTenant('globex', () => inOther.invoices)).to.be.rejectedWith(TenantMismatch, 'built inside tenant "acme" runs inside tenant "globex"');
    await expect(inTenant('globex', () => inOther.users)).to.be.rejectedWith(TenantMismatch);

    const inNone = await built();
    await expect(Promise.resolve(inNone.users)).to.be.rejectedWith(TenantMismatch, 'with no tenant scope');
    await expect(everywhere(() => inNone.invoices)).to.be.rejectedWith(TenantMismatch, 'in the all-tenants scope');
  });

  it('refuses a builder that is no statement on another tenant connection', async () => {
    // TenantScopeMiddleware only sees statements: a schema builder reaches TenantPlacementMiddleware alone
    const built = await inTenant('acme', () => Promise.resolve({ drop: ormConnection('td5').schema().dropTable('td5_absent').ifExists() }));

    await expect(inTenant('globex', () => built.drop)).to.be.rejectedWith(TenantMismatch, 'built inside tenant "acme" runs inside tenant "globex"');
  });

  it('refuses a placed model built outside the tenant it runs in', async () => {
    const built = { invoices: PlacedInvoice.where('Id', 10) };

    await expect(inTenant('acme', () => built.invoices)).to.be.rejectedWith(TenantRequired, 'was built outside tenant "acme"');
  });

  it("checks a placed row's key to a row-mode parent, not the one to a placed parent", async () => {
    await expect(inTenant('acme', () => new PlacedLine({ Id: 1, invoice_id: 10, account_id: 2 }).insert())).to.be.rejectedWith(TenantMismatch, 'names no row of td5_accounts in tenant "acme"');
    await inTenant('acme', () => new PlacedLine({ Id: 2, invoice_id: 10, account_id: 1 }).insert());

    expect(await rowsOn(pgliteOf(placed.orm, 'td5@acme'), 'SELECT "Id" FROM td5_lines')).to.deep.equal([{ Id: 2 }]);
  });

  it('visits every tenant on its own connection with forEachTenant', async () => {
    const totals: number[] = [];
    const report = await forEachTenant(async () => {
      for (const invoice of await PlacedInvoice.where('Id', '>', 0)) totals.push(invoice.Total);
    });

    expect(report.failed).to.deep.equal([]);
    expect(totals.sort((a, b) => a - b)).to.deep.equal([100, 110, 200]);
  });

  // The two cases below run last: they add invoice 13 to acme.
  it('lets tenants and the base take turns on the one PGlite session without carrying a search path over', async () => {
    // every tenant connection and the base are views of one PGlite session: this is the pool a search path would leak through
    const current = (driver: PgliteOrmDriver): Promise<unknown> => rowsOn(driver, 'SELECT current_schema() AS s');
    const onTenant = (tenant: string): Promise<unknown> =>
      inTenant(tenant, () => {
        ormConnection('td5');
        return current(pgliteOf(placed.orm, `td5@${tenant}`));
      });
    const own = await current(placed.base);

    for (let round = 0; round < 2; round++) {
      expect(await onTenant('acme')).to.deep.equal([{ s: 't_acme' }]);
      expect(await current(placed.base)).to.deep.equal(own);
      expect(await onTenant('globex')).to.deep.equal([{ s: 't_globex' }]);
      expect(await current(placed.base)).to.deep.equal(own);
    }

    // interleaved: the session serves one lease at a time, in request order
    const [acme, base, globex] = await Promise.all([onTenant('acme'), current(placed.base), onTenant('globex')]);
    expect([acme, base, globex]).to.deep.equal([[{ s: 't_acme' }], own, [{ s: 't_globex' }]]);
    await expect(rowsOn(placed.base, 'SELECT count(*) FROM td5_invoices')).to.be.rejected;
  });

  it('runs a statement that outlives its transaction on the tenant connection, outside the transaction (#1555)', async () => {
    const later = <T>(fn: () => PromiseLike<T>): Promise<T> => new Promise<void>((resolve) => setTimeout(resolve, 20)).then(fn);

    // started inside a tenant transaction, it runs after the COMMIT, in the transaction's async context
    let afterTenant: Promise<PlacedInvoice | undefined> | undefined;
    await inTenant('acme', () =>
      PlacedInvoice.transaction(async () => {
        await new PlacedInvoice({ Id: 13, Total: 130, user_id: 1 }).insert();
        afterTenant = later(() => PlacedInvoice.where('Id', 13).first());
      }),
    );
    expect((await afterTenant)?.Total).to.equal(130);

    // in the async context of a base transaction that has ended, a tenant lookup is routed, not refused by BET7-I-R2
    let afterBase: Promise<PlacedInvoice | undefined> | undefined;
    await placed.base.transaction(() => {
      afterBase = later(() => inTenant('acme', () => PlacedInvoice.where('Id', 13).first()));
      return Promise.resolve();
    });
    expect((await afterBase)?.Total).to.equal(130);
  });
});
