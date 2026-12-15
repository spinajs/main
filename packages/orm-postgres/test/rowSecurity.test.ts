import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { InvalidArgument, NotSupported } from '@spinajs/exceptions';
import { SchemaQueryBuilder } from '@spinajs/orm';

import { PostgresOrmDriver } from '../src/index.js';

const OFF_WHEN_ALONE = (table: string, literal: string, tag = '$$') =>
  `DO ${tag} BEGIN IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = ${literal}::regclass) THEN ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY; END IF; END ${tag}`;

describe('postgres row level security switches', function () {
  this.timeout(15000);

  let driver: PostgresOrmDriver;

  beforeEach(async () => {
    driver = await DI.resolve(PostgresOrmDriver, [{ Name: 'postgres-row-security-test', Driver: 'orm-driver-postgres' } as any]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  const schema = () => driver.Container.resolve(SchemaQueryBuilder, [driver]);

  it('enables and forces in one statement', () => {
    const out = schema().rowSecurity('docs').enable().force().toDB();
    expect(out.expression).to.eq('ALTER TABLE "docs" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY');
    expect(out.bindings).to.deep.eq([]);
  });

  it('writes the switches in a fixed order, the last call of a pair winning', () => {
    expect(schema().rowSecurity('docs').disable().noForce().toDB().expression).to.eq('ALTER TABLE "docs" NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY');
    expect(schema().rowSecurity('docs').enable().disable().toDB().expression).to.eq('ALTER TABLE "docs" DISABLE ROW LEVEL SECURITY');
    expect(schema().rowSecurity('docs').force().noForce().toDB().expression).to.eq('ALTER TABLE "docs" NO FORCE ROW LEVEL SECURITY');
    expect(schema().rowSecurity('docs').noForce().force().toDB().expression).to.eq('ALTER TABLE "docs" FORCE ROW LEVEL SECURITY');
  });

  it('switches off only while no policy is left on the table', () => {
    expect(schema().rowSecurity('docs').noForce().disable().whenNoPolicyLeft().toDB().expression).to.eq(OFF_WHEN_ALONE('"docs"', `'"docs"'`));
  });

  it('picks a dollar quote the table name does not hold', () => {
    expect(schema().rowSecurity(`o'd"in$$v`).noForce().disable().whenNoPolicyLeft().toDB().expression).to.eq(OFF_WHEN_ALONE(`"o'd""in$$v"`, `'"o''d""in$$v"'`, '$do0$'));
  });

  it('refuses a schema the builder names, like every postgres statement', () => {
    expect(() => schema().rowSecurity('docs').database('s').enable().toDB()).to.throw(NotSupported, /database\('s'\)/);
    expect(() => schema().rowSecurity('docs').database('s').noForce().disable().whenNoPolicyLeft().toDB()).to.throw(NotSupported, /database\('s'\)/);
  });

  it('refuses a statement that switches nothing, and a conditional switch-on', () => {
    expect(() => schema().rowSecurity('docs').toDB()).to.throw(InvalidArgument, /enable\(\)/);
    expect(() => schema().rowSecurity('docs').enable().whenNoPolicyLeft().toDB()).to.throw(InvalidArgument, /whenNoPolicyLeft/);
    expect(() => schema().rowSecurity('docs').disable().force().whenNoPolicyLeft().toDB()).to.throw(InvalidArgument, /whenNoPolicyLeft/);
  });
});
