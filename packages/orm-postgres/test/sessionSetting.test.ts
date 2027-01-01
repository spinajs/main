import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { outer, Wrapper } from '@spinajs/orm';

import { PostgresOrmDriver } from '../src/index.js';

const LIST = `COALESCE(NULLIF(current_setting('app.keys', true), ''), '[]')::jsonb`;
const PEOPLE = `COALESCE(NULLIF(current_setting('app.people', true), ''), '[]')::jsonb`;

describe('postgres session setting conditions', function () {
  this.timeout(15000);

  let driver: PostgresOrmDriver;

  beforeEach(async () => {
    driver = await DI.resolve(PostgresOrmDriver, [{ Name: 'postgres-session-setting-test', Driver: 'orm-driver-postgres' } as any]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('matches a column against a JSON array of strings, qualified by its query', () => {
    const q = driver.select().from('docs', 'd').whereInSessionList('owner', 'app.keys').toDB();
    expect(q.expression).to.eq(`SELECT * FROM "docs" as "d" WHERE "d"."owner" IN (SELECT jsonb_array_elements_text(${LIST}))`);
    expect(q.bindings).to.deep.eq([]);
  });

  it('reads a list from the fallback setting when the named one is unset or empty', () => {
    const q = driver.select().from('docs').whereInSessionList('owner', 'app.more', 'app.keys').toDB();
    expect(q.expression).to.eq(`SELECT * FROM "docs" WHERE "docs"."owner" IN (SELECT jsonb_array_elements_text(COALESCE(NULLIF(current_setting('app.more', true), ''), NULLIF(current_setting('app.keys', true), ''), '[]')::jsonb))`);
  });

  it('matches columns against the fields of a JSON array of objects, with field filters bound', () => {
    const q = driver
      .select()
      .from('docs')
      .whereInSessionRecords({ type: 'owner_type', id: Wrapper.Text('owner_id') }, 'app.people')
      .whereInSessionRecords({ id: 'author_id' }, 'app.people', { type: 'user' })
      .toDB();
    expect(q.expression).to.include(`("docs"."owner_type", CAST("docs"."owner_id" AS TEXT)) IN (SELECT e->>'type', e->>'id' FROM jsonb_array_elements(${PEOPLE}) AS e)`);
    expect(q.expression).to.include(`"docs"."author_id" IN (SELECT e->>'id' FROM jsonb_array_elements(${PEOPLE}) AS e WHERE e->>'type' = ?)`);
    expect(q.bindings).to.deep.eq(['user']);
  });

  it('qualifies plain-string record fields by the query alias, as a list column', () => {
    const q = driver.select().from('docs', 'd').whereInSessionRecords({ type: 'owner_type', id: 'owner_id' }, 'app.people').toDB();
    expect(q.expression).to.eq(`SELECT * FROM "docs" as "d" WHERE ("d"."owner_type", "d"."owner_id") IN (SELECT e->>'type', e->>'id' FROM jsonb_array_elements(${PEOPLE}) AS e)`);
    expect(q.bindings).to.deep.eq([]);
  });

  it('compares the text of a setting', () => {
    const q = driver.select().from('docs').whereSessionSetting('app.bypass', 'on').toDB();
    expect(q.expression).to.eq(`SELECT * FROM "docs" WHERE current_setting('app.bypass', true) = ?`);
    expect(q.bindings).to.deep.eq(['on']);
  });

  it('takes an unset setting as the empty text', () => {
    const q = driver.select().from('docs').whereSessionSetting('app.mode', '').toDB();
    expect(q.expression).to.eq(`SELECT * FROM "docs" WHERE (SELECT COALESCE(current_setting('app.mode', true), '')) = ''`);
    expect(q.bindings).to.deep.eq([]);
  });

  it('compiles only the field names it validated when the caller changes its objects later', () => {
    const fields: Record<string, string> = { id: 'owner_id' };
    const where: Record<string, string> = { type: 'user' };
    const q = driver.select().from('docs').whereInSessionRecords(fields, 'app.people', where);
    fields["x') OR true --"] = 'owner_type';
    where["y') OR true --"] = 'admin';

    const out = q.toDB();
    expect(out.expression).to.not.include("') OR true");
    expect(out.expression).to.eq(`SELECT * FROM "docs" WHERE "docs"."owner_id" IN (SELECT e->>'id' FROM jsonb_array_elements(${PEOPLE}) AS e WHERE e->>'type' = ?)`);
    expect(out.bindings).to.deep.eq(['user']);
  });

  it('qualifies a wrapped list column and a condition in a nested group, also in a clone', () => {
    const q = driver
      .select()
      .from('docs', 'd')
      .whereInSessionList(Wrapper.Text('id'), 'app.keys')
      .where(function () {
        this.whereInSessionRecords({ id: Wrapper.Text('owner_id') }, 'app.people', { type: 'user' });
        this.orWhere('public', true);
      });

    const expected = `SELECT * FROM "docs" as "d" WHERE CAST("d"."id" AS TEXT) IN (SELECT jsonb_array_elements_text(${LIST})) AND ( CAST("d"."owner_id" AS TEXT) IN (SELECT e->>'id' FROM jsonb_array_elements(${PEOPLE}) AS e WHERE e->>'type' = ?) OR "d"."public" = ? )`;
    const original = q.toDB();
    const copy = q.clone().toDB();
    expect(original.expression).to.eq(expected);
    expect(copy.expression).to.eq(expected);
    expect(copy.bindings).to.deep.eq(original.bindings);
  });

  it('quotes plain-string columns in a clone', () => {
    const q = driver.select().from('docs', 'd').whereInSessionList('owner', 'app.keys').whereInSessionRecords({ type: 'owner_type', id: 'owner_id' }, 'app.people', { kind: 'user' });

    const copy = q.clone().toDB();
    expect(copy.expression).to.eq(
      `SELECT * FROM "docs" as "d" WHERE "d"."owner" IN (SELECT jsonb_array_elements_text(${LIST})) AND ("d"."owner_type", "d"."owner_id") IN (SELECT e->>'type', e->>'id' FROM jsonb_array_elements(${PEOPLE}) AS e WHERE e->>'kind' = ?)`,
    );
    expect(copy.bindings).to.deep.eq(['user']);
  });

  it('qualifies a condition inside a whereExist sub-query by the sub-query, also in a clone of the outer query', () => {
    const grants = driver
      .select()
      .from('grants', 'g')
      .whereColumn('doc_id', '=', outer('id'))
      .whereInSessionList('subject', 'app.keys')
      .whereInSessionRecords({ id: Wrapper.Text('owner_id') }, 'app.people', { type: 'user' })
      .whereSessionSetting('app.mode', 'strict');
    // A string filter: a boolean would bind as false or 0 depending on whether an earlier file left the Orm's converters registered.
    const q = driver.select().from('docs', 'd').where('status', 'draft').whereExist(grants);

    const expected =
      `SELECT * FROM "docs" as "d" WHERE "d"."status" = ? AND EXISTS ( SELECT * FROM "grants" as "g" WHERE "g"."doc_id" = "d"."id" AND "g"."subject" IN (SELECT jsonb_array_elements_text(${LIST}))` +
      ` AND CAST("g"."owner_id" AS TEXT) IN (SELECT e->>'id' FROM jsonb_array_elements(${PEOPLE}) AS e WHERE e->>'type' = ?) AND current_setting('app.mode', true) = ? )`;
    const original = q.toDB();
    const copy = q.clone().toDB();
    expect(original.expression).to.eq(expected);
    expect(original.bindings).to.deep.eq(['draft', 'user', 'strict']);
    expect(copy.expression).to.eq(expected);
    expect(copy.bindings).to.deep.eq(original.bindings);
  });

  it('refuses a setting or field name it would have to quote', () => {
    expect(() => driver.select().from('docs').whereInSessionList('owner', "app.x'; --")).to.throw(InvalidArgument);
    expect(() => driver.select().from('docs').whereInSessionList('owner', 'nodot')).to.throw(InvalidArgument);
    expect(() => driver.select().from('docs').whereInSessionList('owner', 'app.keys', "app.x'; --")).to.throw(InvalidArgument);
    expect(() => driver.select().from('docs').whereInSessionRecords({ "i'd": 'owner' }, 'app.people')).to.throw(InvalidArgument);
    expect(() => driver.select().from('docs').whereInSessionRecords({}, 'app.people')).to.throw(InvalidArgument);
  });

  it('compares a column with the text of a setting, an unset or empty one matching no row', () => {
    const q = driver.select().from('docs').whereColumnIsSessionSetting('tenant_id', 'app.tenant').toDB();
    expect(q.expression).to.eq(`SELECT * FROM "docs" WHERE "docs"."tenant_id" = NULLIF(current_setting('app.tenant', true), '')`);
    expect(q.bindings).to.deep.eq([]);
  });

  it('asks whether the user running the statement holds a role', () => {
    const q = driver.select().from('docs').whereMemberOfRole('app_ops').toDB();
    expect(q.expression).to.eq(`SELECT * FROM "docs" WHERE pg_has_role(?, 'MEMBER')`);
    expect(q.bindings).to.deep.eq(['app_ops']);
    expect(() => driver.select().from('docs').whereMemberOfRole('')).to.throw(InvalidArgument);
  });

  // JSON.parse stands in for a JavaScript or JSON caller the compiler does not check.
  for (const json of ['null', '42']) {
    it(`refuses a role of ${json}`, () => {
      const role: string = JSON.parse(json);
      expect(() => driver.select().from('docs').whereMemberOfRole(role)).to.throw(InvalidArgument, /name the role/);
    });
  }
});
