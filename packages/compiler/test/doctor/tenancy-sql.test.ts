import 'mocha';
import { expect } from 'chai';
import { GENERIC_SQL_DIALECT, parseSql } from '../../src/sql/index.js';
import { unconfinedTables } from '../../src/sql/tenant-predicates.js';
import type { ModelSqlQuery } from '@spinajs/manifest';
import { tenancyRawSql } from '../../src/doctor/rules/tenancy-sql.js';
import { src } from './fixture.js';
import { ctx, manifest, messages, model, tenantModel } from './tenancy-fixture.js';

const TENANT_COLUMNS = new Map([
  ['invoices', 'tenant_id'],
  ['items', 'tenant_id'],
  ['payments', 'org_id'],
]);

function unconfined(text: string): string[] {
  const parsed = parseSql(text, GENERIC_SQL_DIALECT);
  if (!parsed.ok) throw new Error(parsed.message);
  return unconfinedTables(parsed.statements, TENANT_COLUMNS).map((t) => `${t.table}.${t.column}`);
}

describe('sql: tenant tables a statement leaves unconfined', () => {
  it('accepts a predicate on the tenant column that is an AND term of WHERE, qualified or not', () => {
    expect(unconfined('SELECT * FROM invoices WHERE tenant_id = ? AND id = ?')).to.deep.equal([]);
    expect(unconfined('SELECT * FROM invoices i WHERE i.tenant_id IN (?) AND (i.id = ? OR i.id = ?)')).to.deep.equal([]);
    expect(unconfined('DELETE FROM payments WHERE org_id = ?')).to.deep.equal([]);
    expect(unconfined('SELECT * FROM countries')).to.deep.equal([]);
  });

  it("reports a tenant table without one, with one only under an OR, or with another table's column name", () => {
    expect(unconfined('SELECT * FROM invoices WHERE id = ?')).to.deep.equal(['invoices.tenant_id']);
    expect(unconfined('SELECT * FROM invoices WHERE tenant_id = ? OR id = ?')).to.deep.equal(['invoices.tenant_id']);
    expect(unconfined('UPDATE invoices SET status = ? WHERE id = ?')).to.deep.equal(['invoices.tenant_id']);
    expect(unconfined('DELETE FROM payments WHERE tenant_id = ?')).to.deep.equal(['payments.org_id']);
    expect(unconfined('SELECT * FROM invoices WHERE tenant_id <> ?')).to.deep.equal(['invoices.tenant_id']);
    expect(unconfined('SELECT * FROM invoices WHERE tenant_id != ?')).to.deep.equal(['invoices.tenant_id']);
  });

  it('checks every tenant table of a join; a join on the tenant columns confines both only when one is confined', () => {
    expect(unconfined('SELECT i.id FROM invoices i JOIN items t ON t.invoice_id = i.id AND t.tenant_id = i.tenant_id WHERE i.tenant_id = ?')).to.deep.equal([]);
    expect(unconfined('SELECT i.id FROM invoices i JOIN items t ON t.invoice_id = i.id WHERE i.tenant_id = ?')).to.deep.equal(['items.tenant_id']);
    expect(unconfined('SELECT i.id FROM invoices i JOIN items t ON t.tenant_id = i.tenant_id WHERE i.id = ?')).to.deep.equal(['invoices.tenant_id', 'items.tenant_id']);
    // The ON of an outer join keeps the rows of its preserved side.
    expect(unconfined('SELECT i.id FROM invoices i LEFT JOIN items t ON t.invoice_id = i.id AND t.tenant_id = i.tenant_id WHERE i.tenant_id = ?')).to.deep.equal([]);
    expect(unconfined('SELECT i.id FROM invoices i LEFT JOIN items t ON t.invoice_id = i.id AND i.tenant_id = ?')).to.deep.equal(['invoices.tenant_id', 'items.tenant_id']);
    expect(unconfined('SELECT i.id FROM invoices i LEFT JOIN items t ON t.tenant_id = i.tenant_id AND t.tenant_id = ?')).to.deep.equal(['invoices.tenant_id']);
    expect(unconfined('SELECT i.id FROM invoices i RIGHT JOIN items t ON i.tenant_id = ? WHERE t.tenant_id = ?')).to.deep.equal(['invoices.tenant_id']);
  });

  it('checks sub-selects, union members and CTE bodies, and lets a sub-select compare with a column of the outer query', () => {
    expect(unconfined('SELECT * FROM invoices WHERE tenant_id = ? AND id IN (SELECT invoice_id FROM items)')).to.deep.equal(['items.tenant_id']);
    expect(unconfined('SELECT * FROM invoices WHERE tenant_id = ? AND id IN (SELECT invoice_id FROM items WHERE items.tenant_id = invoices.tenant_id)')).to.deep.equal([]);
    expect(unconfined('SELECT id FROM invoices WHERE tenant_id = ? UNION SELECT id FROM items')).to.deep.equal(['items.tenant_id']);
    expect(unconfined('WITH invoices AS (SELECT * FROM payments WHERE org_id = ?) SELECT * FROM invoices')).to.deep.equal([]);
  });

  it('needs the tenant column in the column list of an INSERT, and does not judge one without a list', () => {
    expect(unconfined('INSERT INTO invoices (id, status) VALUES (?, ?)')).to.deep.equal(['invoices.tenant_id']);
    expect(unconfined('INSERT INTO invoices (id, tenant_id) VALUES (?, ?)')).to.deep.equal([]);
    expect(unconfined('INSERT INTO invoices VALUES (?, ?, ?)')).to.deep.equal([]);
    expect(unconfined('REPLACE INTO invoices (id, status) VALUES (?, ?)')).to.deep.equal(['invoices.tenant_id']);
    expect(unconfined('REPLACE INTO invoices (id, tenant_id) VALUES (?, ?)')).to.deep.equal([]);
  });

  it('reports every tenant table a TRUNCATE empties, which no predicate can confine', () => {
    expect(unconfined('TRUNCATE TABLE invoices')).to.deep.equal(['invoices.tenant_id']);
    expect(unconfined('TRUNCATE TABLE countries')).to.deep.equal([]);
  });
});

describe('doctor: TEN002 raw SQL on a tenant table', () => {
  const query = (text: string, line: number, over: Partial<ModelSqlQuery> = {}): ModelSqlQuery => ({ id: `app:q${line}`, text, placeholders: 1, dynamic: false, source: src('src/reports.ts', line), ...over });
  const models = [tenantModel('Invoice', {}), tenantModel('Vault', { isolation: 'schema' }), model('Country', { tableName: 'countries' })];
  const unscoped = (table: string, column = 'tenant_id'): string => `Raw SQL on tenant table ${table} has no predicate on its tenant column ${column}: it reads or writes the rows of every tenant. Add ${column} = ? with the current tenant`;

  it('reports a template of the app that leaves a row-mode tenant table unconfined', () => {
    const sqlQueries = [
      query('SELECT * FROM invoices WHERE status = ?', 2),
      query('SELECT * FROM invoices WHERE tenant_id = ? AND status = ?', 4),
      query('SELECT * FROM vaults', 6),
      query('SELECT * FROM countries', 8),
    ];
    expect(messages(tenancyRawSql.run(manifest(models, {}, { sqlQueries }), ctx()))).to.deep.equal([unscoped('invoices')]);
  });

  it('reports a TRUNCATE template of a tenant table, which the SQL rules do not analyse', () => {
    const sqlQueries = [query('TRUNCATE TABLE invoices', 2), query('truncate countries', 4)];
    expect(messages(tenancyRawSql.run(manifest(models, {}, { sqlQueries }), ctx()))).to.deep.equal([unscoped('invoices')]);
  });

  it('takes the tenant column from tenancy.orm.column with --config', () => {
    const sqlQueries = [query('SELECT * FROM invoices WHERE tenant_id = ?', 2)];
    expect(messages(tenancyRawSql.run(manifest(models, {}, { sqlQueries }), ctx({ config: { tenancy: { orm: { column: 'org_id' } } } })))).to.deep.equal([unscoped('invoices', 'org_id')]);
  });

  it('takes the tenant column the build recorded without --config', () => {
    const sqlQueries = [query('SELECT * FROM invoices WHERE tenant_id = ?', 2)];
    expect(messages(tenancyRawSql.run(manifest(models, {}, { sqlQueries, tenancyDefaults: { column: 'org_id' } }), ctx()))).to.deep.equal([unscoped('invoices', 'org_id')]);
  });

  it('leaves out a template of a dependency, a dynamic one, one that does not parse, and one under an ignore comment', () => {
    const sqlQueries = [
      query('SELECT * FROM invoices', 2, { source: src('src/lib.ts', 2, '@x/lib') }),
      query('SELECT * FROM invoices WHERE ?', 4, { dynamic: true }),
      query('SELECT FROM WHERE', 6),
      query('SELECT * FROM invoices', 10),
    ];
    const ignores = [{ code: 'TEN002', reason: 'the usage export reads every tenant', source: src('src/reports.ts', 9) }];
    expect(tenancyRawSql.run(manifest(models, { ignores }, { sqlQueries }), ctx())).to.deep.equal([]);
  });

  it('reports a template of a package spinajs.doctor.ownPackages lists', () => {
    const sqlQueries = [query('SELECT * FROM invoices', 2, { source: src('src/lib.ts', 2, '@x/lib') })];
    const m = manifest(models, {}, { sqlQueries });
    expect(tenancyRawSql.run(m, ctx())).to.deep.equal([]);
    expect(messages(tenancyRawSql.run(m, ctx({ ownPackages: ['@x/*'] })))).to.deep.equal([unscoped('invoices')]);
  });

  it('reports nothing for an app without tenant models', () => {
    const plain = manifest([model('Invoice')], {}, { sqlQueries: [query('SELECT * FROM invoices', 2)] });
    expect(tenancyRawSql.run(plain, ctx())).to.deep.equal([]);
  });
});
