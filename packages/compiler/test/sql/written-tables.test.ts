import 'mocha';
import { expect } from 'chai';
import type { SqlDialectProfile } from '@spinajs/manifest';
import { GENERIC_SQL_DIALECT, parseSql } from '../../src/sql/index.js';
import { writtenTables } from '../../src/sql/parse.js';

const TRANSACT_SQL: SqlDialectProfile = { ...GENERIC_SQL_DIALECT, name: 'mssql', grammar: 'TransactSQL', placeholders: 'at-p0' };

const written = (text: string, profile = GENERIC_SQL_DIALECT): string[] | 'no parse' => {
  const parsed = parseSql(text, profile);
  return parsed.ok ? writtenTables(parsed.statements) : 'no parse';
};

describe('writtenTables', () => {
  it('names the table an insert, an update or a delete writes, lower-cased', () => {
    expect(written('INSERT INTO Invoices (id, status) VALUES (?, ?)')).to.deep.equal(['invoices']);
    expect(written('UPDATE invoices SET status = ? WHERE customer_id IN (SELECT id FROM customers)')).to.deep.equal(['invoices']);
    expect(written('DELETE FROM invoices WHERE id = ?')).to.deep.equal(['invoices']);
    expect(written('REPLACE INTO invoices (id, status) VALUES (?, ?)')).to.deep.equal(['invoices']);
  });

  it('names no table for a select', () => {
    expect(written('SELECT i.id FROM invoices i JOIN customers c ON c.id = i.customer_id')).to.deep.equal([]);
  });

  it('names each table once over all the statements of a template', () => {
    expect(written('UPDATE invoices SET status = ?; DELETE FROM payments WHERE id = ?; UPDATE invoices SET due = ?')).to.deep.equal(['invoices', 'payments']);
  });

  it('resolves a target named by the alias of its FROM table', () => {
    expect(written('DELETE i FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE c.closed = ?')).to.deep.equal(['invoices']);
    expect(written('DELETE i, c FROM invoices i JOIN customers c ON c.id = i.customer_id')).to.deep.equal(['invoices', 'customers']);
    expect(written('UPDATE i SET status = ? FROM invoices i JOIN customers c ON c.id = i.customer_id', TRANSACT_SQL)).to.deep.equal(['invoices']);
    expect(written('DELETE i FROM invoices i JOIN customers c ON c.id = i.customer_id', TRANSACT_SQL)).to.deep.equal(['invoices']);
  });
});
