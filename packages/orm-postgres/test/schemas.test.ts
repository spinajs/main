import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import type { IDriverOptions } from '@spinajs/orm';

import { PostgresOrmDriver } from '../src/index.js';

// Driver objects that never connect.
const postgres = async (options?: Record<string, unknown>): Promise<PostgresOrmDriver> => await DI.child().resolve<PostgresOrmDriver>(PostgresOrmDriver, [{ Name: 'pg', Driver: 'orm-driver-postgres', Options: options }]);

describe('postgres schemas() and optionsForSchemas()', () => {
  it('reads the schemas from Options.Schema, public when it names none', async () => {
    expect((await postgres()).schemas()).to.deep.equal(['public']);
    expect((await postgres({})).schemas()).to.deep.equal(['public']);
    expect((await postgres({ Schema: 'app' })).schemas()).to.deep.equal(['app']);
    expect((await postgres({ Schema: ['app', 'public'] })).schemas()).to.deep.equal(['app', 'public']);
  });

  it('writes the schemas as the search path list, also for one schema, and keeps the other options', async () => {
    const driver = await postgres();
    const options: IDriverOptions = { Name: 'pg-view', Driver: 'orm-driver-postgres', Host: 'db', Options: { Schema: 'app', Ssl: true } };

    const placed = driver.optionsForSchemas(['first', 'app'], options);

    expect(placed).to.deep.equal({ Name: 'pg-view', Driver: 'orm-driver-postgres', Host: 'db', Options: { Schema: ['first', 'app'], Ssl: true } });
    expect(driver.optionsForSchemas(['only'], options).Options).to.deep.equal({ Schema: ['only'], Ssl: true });
  });

  it('does not change the options it is given', async () => {
    const driver = await postgres();
    const schemas = ['first', 'app'];
    const options: IDriverOptions = { Name: 'pg-view', Driver: 'orm-driver-postgres', Options: { Schema: 'app', Ssl: true } };

    const placed = driver.optionsForSchemas(schemas, options);
    schemas.push('later');

    expect(options).to.deep.equal({ Name: 'pg-view', Driver: 'orm-driver-postgres', Options: { Schema: 'app', Ssl: true } });
    expect(placed.Options).to.deep.equal({ Schema: ['first', 'app'], Ssl: true });
  });

  it('refuses a list without a schema name, which would open on the default search path', async () => {
    const driver = await postgres({ Schema: 'app' });

    expect(() => driver.optionsForSchemas([])).to.throw(InvalidArgument, 'optionsForSchemas() on connection pg needs at least one schema and no empty name');
    expect(() => driver.optionsForSchemas(['app', ''])).to.throw(InvalidArgument, 'optionsForSchemas() on connection pg needs at least one schema and no empty name');
    expect(() => driver.optionsForSchemas([], { Name: 'pg-view', Driver: 'orm-driver-postgres' })).to.throw(InvalidArgument, 'on connection pg-view');
  });

  it('starts from its own options when none are given', async () => {
    const driver = await postgres({ Schema: 'app', Ssl: true });

    const placed = driver.optionsForSchemas(['first', 'app']);

    expect(placed.Name).to.equal('pg');
    expect(placed.Driver).to.equal('orm-driver-postgres');
    expect(placed.Options).to.deep.equal({ Schema: ['first', 'app'], Ssl: true });
    expect(driver.Options.Options).to.deep.equal({ Schema: 'app', Ssl: true });
  });

  it('writes options without an Options object', async () => {
    const driver = await postgres();

    expect(driver.optionsForSchemas(['first'], { Name: 'bare', Driver: 'orm-driver-postgres' })).to.deep.equal({ Name: 'bare', Driver: 'orm-driver-postgres', Options: { Schema: ['first'] } });
  });
});
