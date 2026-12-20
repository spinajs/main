import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { OrmException } from '@spinajs/orm';

import { IPgSuite, openSuite } from './harness.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('postgres integration - dropUnique()', function () {
  this.timeout(60000);

  let suite: IPgSuite;
  const uniqueNames = async (table: string) => (await suite.driver.schema().tableIndexes(table)).filter((i) => i.unique && !i.primary).map((i) => i.name).sort();

  before(async function () {
    suite = await openSuite(this, { name: 'tl02b6' });
  });

  after(async () => {
    await suite?.close();
  });

  it('drops the constraint of a unique column', async () => {
    await suite.driver.schema().createTable('tk_column', (table) => {
      table.int('id').primaryKey().autoIncrement();
      table.string('slug', 64).unique();
    });
    expect(await uniqueNames('tk_column')).to.deep.equal(['tk_column_slug_key']);

    await suite.driver.schema().alterTable('tk_column', (table) => table.dropUnique(['slug']));

    expect(await uniqueNames('tk_column')).to.deep.equal([]);
    await suite.raw("INSERT INTO tk_column (slug) VALUES ('same'), ('same')");
  });

  it('drops a composite unique index over the columns in order, and refuses them out of order', async () => {
    await suite.raw('CREATE TABLE tk_composite (id serial PRIMARY KEY, a int, b int)');
    await suite.raw('CREATE UNIQUE INDEX tk_composite_ab ON tk_composite (a, b)');

    await expect(suite.driver.schema().alterTable('tk_composite', (table) => table.dropUnique(['b', 'a']))).to.be.rejectedWith(OrmException, 'table tk_composite has no unique key over (b, a)');
    expect(await uniqueNames('tk_composite')).to.deep.equal(['tk_composite_ab']);

    await suite.driver.schema().alterTable('tk_composite', (table) => table.dropUnique(['a', 'b']));
    expect(await uniqueNames('tk_composite')).to.deep.equal([]);
  });

  it('never drops the primary key', async () => {
    await suite.raw('CREATE TABLE tk_primary (id int PRIMARY KEY)');

    await expect(suite.driver.schema().alterTable('tk_primary', (table) => table.dropUnique(['id']))).to.be.rejectedWith(OrmException, 'table tk_primary has no unique key over (id)');
    expect((await suite.driver.schema().tableIndexes('tk_primary')).filter((i) => i.primary)).to.have.length(1);
  });

  it('drops both a constraint and an extra unique index over the same column', async () => {
    await suite.raw('CREATE TABLE tk_both (id serial PRIMARY KEY, slug text UNIQUE)');
    await suite.raw('CREATE UNIQUE INDEX tk_both_slug_extra ON tk_both (slug)');
    expect(await uniqueNames('tk_both')).to.deep.equal(['tk_both_slug_extra', 'tk_both_slug_key']);

    await suite.driver.schema().alterTable('tk_both', (table) => table.dropUnique(['slug']));

    expect(await uniqueNames('tk_both')).to.deep.equal([]);
  });

  it('leaves a partial unique index, and refuses when it is the only key', async () => {
    await suite.raw('CREATE TABLE tk_partial (id serial PRIMARY KEY, slug text UNIQUE, deleted_at timestamptz)');
    await suite.raw('CREATE UNIQUE INDEX tk_partial_live ON tk_partial (slug) WHERE deleted_at IS NULL');

    await suite.driver.schema().alterTable('tk_partial', (table) => table.dropUnique(['slug']));
    expect(await uniqueNames('tk_partial')).to.deep.equal(['tk_partial_live']);

    await expect(suite.driver.schema().alterTable('tk_partial', (table) => table.dropUnique(['slug']))).to.be.rejectedWith(OrmException, 'table tk_partial has no unique key over (slug)');
    expect(await uniqueNames('tk_partial')).to.deep.equal(['tk_partial_live']);
  });

  it('changes nothing when it refuses', async () => {
    await suite.raw('CREATE TABLE tk_refused (id serial PRIMARY KEY, slug text UNIQUE, code text)');

    await expect(suite.driver.schema().alterTable('tk_refused', (table) => table.dropUnique(['code']))).to.be.rejectedWith(OrmException, 'table tk_refused has no unique key over (code)');

    expect(await uniqueNames('tk_refused')).to.deep.equal(['tk_refused_slug_key']);
  });

  it('matches no expression index, no plain index and no key shorter than the columns', async () => {
    await suite.raw('CREATE TABLE tk_other (id serial PRIMARY KEY, slug text, code text)');
    await suite.raw('CREATE UNIQUE INDEX tk_other_slug_lower ON tk_other (slug, lower(code))');
    await suite.raw('CREATE INDEX tk_other_slug ON tk_other (slug)');
    await suite.raw('CREATE UNIQUE INDEX tk_other_code ON tk_other (code)');
    const before = (await suite.driver.schema().tableIndexes('tk_other')).map((i) => i.name).sort();

    await expect(suite.driver.schema().alterTable('tk_other', (table) => table.dropUnique(['slug']))).to.be.rejectedWith(OrmException, 'table tk_other has no unique key over (slug)');
    await expect(suite.driver.schema().alterTable('tk_other', (table) => table.dropUnique(['code', 'slug']))).to.be.rejectedWith(OrmException, 'table tk_other has no unique key over (code, slug)');

    expect((await suite.driver.schema().tableIndexes('tk_other')).map((i) => i.name).sort()).to.deep.equal(before);
  });

  it('drops no key when a later drop fails', async () => {
    await suite.raw('CREATE TABLE tk_atomic (id serial PRIMARY KEY, slug text CONSTRAINT tk_atomic_slug_key UNIQUE)');
    await suite.raw('CREATE TABLE tk_atomic_ref (id serial PRIMARY KEY, slug text REFERENCES tk_atomic (slug))');
    await suite.raw('CREATE UNIQUE INDEX tk_atomic_slug_extra ON tk_atomic (slug)');

    await expect(suite.driver.schema().alterTable('tk_atomic', (table) => table.dropUnique(['slug']))).to.be.rejected;

    expect(await uniqueNames('tk_atomic')).to.deep.equal(['tk_atomic_slug_extra', 'tk_atomic_slug_key']);
  });
});
