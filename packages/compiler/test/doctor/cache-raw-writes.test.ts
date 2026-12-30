import 'mocha';
import { expect } from 'chai';
import type { CacheModelEntry, Manifest, ModelEntry, ModelSqlQuery } from '@spinajs/manifest';
import { rawWriteOnCachedTable } from '../../src/doctor/rules/cache-raw-writes.js';
import { fixture, src } from './fixture.js';

const ctx = { cwd: '/fixture', fileExists: () => true, fragmentMtime: () => undefined, libMtime: () => undefined };
const model = (className: string, tableName: string, connection?: string): ModelEntry => ({ id: `app:${className}`, className, tableName, ...(connection ? { connection } : {}), columns: [], relations: [], source: src('src/models.ts') });
const cacheable = (className: string): CacheModelEntry => ({ model: `app:${className}`, source: src('src/models.ts') });
const query = (text: string, line: number, extra: Partial<ModelSqlQuery> = {}): ModelSqlQuery => ({ id: `src/jobs.ts:${line}:1`, text, placeholders: 0, dynamic: false, source: src('src/jobs.ts', line), ...extra });
const found = (m: Manifest): unknown[][] => rawWriteOnCachedTable.run(m, ctx).map((d) => [d.code, d.severity, d.message, d.source?.line]);
const stale = (table: string, className: string): string =>
  `This sql template writes table '${table}' of ${className}, a model declared cacheable, and the cache does not see raw SQL: cached reads of the table stay stale until their TTL. Call model(${className}) of the service CachedModelInvalidator (@spinajs/cache-orm) after the write, then mark the template with the comment -- spinajs-cache-invalidated.`;

const models = [model('Invoice', 'invoices'), model('Customer', 'customers', 'reports'), model('Order', 'orders')];

describe('CACHE003 raw writes on the table of a cached model', () => {
  it('reports an insert, update or delete of a cached table on its connection, compared without case', () => {
    const m = fixture({
      models,
      cacheModels: [cacheable('Invoice'), cacheable('Customer')],
      sqlQueries: [
        query('UPDATE invoices SET status = ? WHERE due < ?', 3),
        query('INSERT INTO INVOICES (id) VALUES (?)', 5),
        query('DELETE FROM orders WHERE id = ?', 7),
        query('SELECT * FROM invoices', 9),
        query('UPDATE customers SET name = ?', 11),
        query('UPDATE customers SET name = ?', 13, { connection: 'reports' }),
        query('UPDATE invoices SET status = ? -- spinajs-cache-invalidated', 15),
        query('UPDATE invoices SET status = ?', 17, { dynamic: true }),
        query('DELETE FROM invoices WHERE id = ?', 19),
      ],
    });
    expect(found(m)).to.deep.equal([
      ['CACHE003', 'warning', stale('invoices', 'Invoice'), 3],
      ['CACHE003', 'warning', stale('invoices', 'Invoice'), 5],
      ['CACHE003', 'warning', stale('customers', 'Customer'), 13],
      ['CACHE003', 'warning', stale('invoices', 'Invoice'), 19],
    ]);
  });

  it('reports nothing without cacheable models', () => {
    expect(found(fixture({ models, sqlQueries: [query('UPDATE invoices SET status = ?', 3)] }))).to.deep.equal([]);
  });
});
