import * as chai from 'chai';
import 'mocha';

import { DI } from '@spinajs/di';
import type { IWhereBuilder } from '@spinajs/orm';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';

import { RelationColumnTerm, RelationOwnerTerm, RelationSelfTerm } from '../../src/lists/relation-terms.js';
import type { RlsRow } from '../../src/plan/index.js';
import { rlsRow } from '../../src/rls/index.js';

const expect = chai.expect;

const PRINCIPALS = `jsonb_array_elements(COALESCE(NULLIF(current_setting('spina.principal', true), ''), '[]')::jsonb) AS e`;
// Wrapper.Text on Postgres: accept either spelling, the boolean structure is what is pinned.
const text = (column: string): string => `(?:CAST\\("docs"\\."${column}" AS TEXT\\)|"docs"\\."${column}"::text)`;

describe('relation terms in a row level security policy', () => {
  let driver: PostgresOrmDriver;

  before(async () => {
    driver = await DI.child().resolve(PostgresOrmDriver, [{ Name: 'authz-orm-rls-relations', Driver: 'orm-driver-postgres' }]);
  });

  const using = (apply: (where: IWhereBuilder<unknown>, row: RlsRow) => void): string => {
    const row = rlsRow(driver, {
      type: 'doc',
      table: 'docs',
      idColumn: 'id',
      ancestorTable: 'authz_resource_ancestor',
      parents: [],
      relations: (n) => (n === 'owner' ? { column: 'author_id' } : n === 'self' ? { column: 'user_id' } : n === 'editor' ? { column: 'editor_id', typeColumn: 'editor_type' } : undefined),
    });
    return driver
      .schema()
      .createPolicy('p', 'docs', (p) => apply(p, row))
      .toDB().expression as string;
  };

  it('owner: the owner column holds a user of the session', () => {
    const sql = using((w, row) => new RelationOwnerTerm().applyRls({ principals: [{ type: 'user', id: 'ignored' }] }, w, row));
    expect(sql).to.match(new RegExp(`USING \\(${text('author_id')} IN \\(SELECT e->>'id' FROM `));
    expect(sql).to.include(`${PRINCIPALS} WHERE e->>'type' = 'user')`);
    expect(sql).to.not.include('ignored');
  });

  it('self: the row is a user of the session', () => {
    const sql = using((w, row) => new RelationSelfTerm().applyRls({ principals: [] }, w, row));
    expect(sql).to.match(new RegExp(`USING \\(${text('user_id')} IN \\(SELECT e->>'id' FROM `));
    expect(sql).to.include(`WHERE e->>'type' = 'user')`);
  });

  it('a column relation with a type column matches type and id', () => {
    const sql = using((w, row) => new RelationColumnTerm().applyRls({ relation: 'editor', principals: [] }, w, row));
    expect(sql).to.match(new RegExp(`USING \\(\\(${text('editor_type')}, ${text('editor_id')}\\) IN \\(SELECT e->>'type', e->>'id' FROM `));
    expect(sql).to.not.include(`WHERE e->>'type' = 'user'`);
  });

  it('refuses a relation the table does not have', () => {
    expect(() => using((w, row) => new RelationColumnTerm().applyRls({ relation: 'reviewer', principals: [] }, w, row))).to.throw("resource type 'doc' has no reviewer column");
  });

  it('never writes a principal from the args into the policy', () => {
    expect(using((w, row) => new RelationOwnerTerm().applyRls({ principals: [{ type: 'user', id: "x' OR true --" }] }, w, row))).to.not.include('OR true');
  });
});
