import 'mocha';
import { expect } from 'chai';
import { GENERIC_SQL_DIALECT, parseSql } from '../../src/sql/index.js';
import { writtenTables } from '../../src/sql/parse.js';

const written = (text: string): string[] | 'no parse' => {
  const parsed = parseSql(text, GENERIC_SQL_DIALECT);
  return parsed.ok ? writtenTables(parsed.statements) : 'no parse';
};

describe('writtenTables', () => {
  it('names the table an insert, an update or a delete writes, lower-cased', () => {
    expect(written('INSERT INTO Invoices (id, status) VALUES (?, ?)')).to.deep.equal(['invoices']);
    expect(written('UPDATE invoices SET status = ? WHERE customer_id IN (SELECT id FROM customers)')).to.deep.equal(['invoices']);
    expect(written('DELETE FROM invoices WHERE id = ?')).to.deep.equal(['invoices']);
  });

  it('names no table for a select', () => {
    expect(written('SELECT i.id FROM invoices i JOIN customers c ON c.id = i.customer_id')).to.deep.equal([]);
  });
});
