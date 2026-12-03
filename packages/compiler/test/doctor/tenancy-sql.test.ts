import 'mocha';
import { expect } from 'chai';
import { GENERIC_SQL_DIALECT, parseSql } from '../../src/sql/index.js';
import { unconfinedTables } from '../../src/sql/tenant-predicates.js';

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
  });
});
