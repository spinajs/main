import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Wrapper } from '@spinajs/orm';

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

  it('compares the text of a setting', () => {
    const q = driver.select().from('docs').whereSessionSetting('app.bypass', 'on').toDB();
    expect(q.expression).to.eq(`SELECT * FROM "docs" WHERE current_setting('app.bypass', true) = ?`);
    expect(q.bindings).to.deep.eq(['on']);
  });

  it('refuses a setting or field name it would have to quote', () => {
    expect(() => driver.select().from('docs').whereInSessionList('owner', "app.x'; --")).to.throw(InvalidArgument);
    expect(() => driver.select().from('docs').whereInSessionList('owner', 'nodot')).to.throw(InvalidArgument);
    expect(() => driver.select().from('docs').whereInSessionRecords({ "i'd": 'owner' }, 'app.people')).to.throw(InvalidArgument);
    expect(() => driver.select().from('docs').whereInSessionRecords({}, 'app.people')).to.throw(InvalidArgument);
  });
});
