import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { SchemaQueryBuilder } from '@spinajs/orm';
import type { PolicyFilter } from '@spinajs/orm';

import { PostgresOrmDriver } from '../src/index.js';

describe('postgres policy catalog condition', function () {
  this.timeout(15000);

  let driver: PostgresOrmDriver;

  beforeEach(async () => {
    driver = await DI.resolve(PostgresOrmDriver, [{ Name: 'postgres-policy-catalog-test', Driver: 'orm-driver-postgres' } as any]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('reads the policies of a table, the table bound as the catalog spells it', () => {
    const q = driver.select().from('docs').wherePolicyExists('odd"name').toDB();
    expect(q.expression).to.eq('SELECT * FROM "docs" WHERE EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = ?::regclass)');
    expect(q.bindings).to.deep.eq(['"odd""name"']);
  });

  it('filters by kind and leaves named policies out', () => {
    const q = driver.select().from('docs').wherePolicyExists('docs', { permissive: true, except: ['mine', 'yours'] }).wherePolicyExists('docs', { permissive: false }).toDB();
    expect(q.expression).to.eq(
      'SELECT * FROM "docs" WHERE EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = ?::regclass AND polpermissive AND polname NOT IN (?, ?)) AND EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = ?::regclass AND NOT polpermissive)',
    );
    expect(q.bindings).to.deep.eq(['"docs"', 'mine', 'yours', '"docs"']);
  });

  it('writes the read into a policy as literals, negated with whereNot', () => {
    const out = driver.Container.resolve(SchemaQueryBuilder, [driver])
      .createPolicy('open', 'docs', (p) => {
        p.for('ALL').whereNot(function () {
          this.wherePolicyExists('docs', { permissive: true, except: ['open'] });
        });
      })
      .toDB();
    expect(out.expression).to.match(/USING \(NOT \( EXISTS \(SELECT 1 FROM pg_catalog\.pg_policy WHERE polrelid = '"docs"'::regclass AND polpermissive AND polname NOT IN \('open'\)\) \)\)$/);
    expect(out.bindings).to.deep.eq([]);
  });

  it('refuses an empty table name', () => {
    expect(() => driver.select().from('docs').wherePolicyExists('')).to.throw(InvalidArgument);
  });

  // JSON.parse stands in for a JavaScript or JSON caller the compiler does not check.
  for (const json of ['null', '42']) {
    it(`refuses a table name of ${json}`, () => {
      const table: string = JSON.parse(json);
      expect(() => driver.select().from('docs').wherePolicyExists(table)).to.throw(InvalidArgument);
    });
  }

  for (const json of ['{"except":[null]}', '{"except":[""]}', '{"except":[42]}', '{"except":"mine"}', '{"except":null}', '{"permissive":null}', '{"permissive":"yes"}']) {
    it(`refuses the filter ${json}`, () => {
      const filter: PolicyFilter = JSON.parse(json);
      expect(() => driver.select().from('docs').wherePolicyExists('docs', filter)).to.throw(InvalidArgument);
    });
  }

  it('reads an empty except list as no exception', () => {
    const q = driver.select().from('docs').wherePolicyExists('docs', { except: [] }).toDB();
    expect(q.expression).to.eq('SELECT * FROM "docs" WHERE EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = ?::regclass)');
    expect(q.bindings).to.deep.eq(['"docs"']);
  });
});
