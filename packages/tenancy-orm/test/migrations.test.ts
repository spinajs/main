import 'mocha';
import { expect } from 'chai';
import { FilesystemMigrationSource } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { Tenants_2026_11_16_00_00_00, Tenants_2026_12_01_00_00_00 } from '../src/index.js';
import { bootApp } from './support/app.js';

describe('the migrations of the test app', function () {
  this.timeout(30_000);

  let app: TestApp;

  before(async () => {
    app = await bootApp();
  });

  after(async () => {
    await app?.dispose();
  });

  // The default directories also hold the built copy in lib/: a second class of the same name, which DI warns about.
  it('are discovered once each, as the classes the suites import', async () => {
    const found = await (await app.resolve(FilesystemMigrationSource)).getMigrations();

    // the barrel of src/migrations lists each class a second time; the Orm merges by class
    expect([...new Set(found.filter((m) => m.name.startsWith('Tenants_')).map((m): unknown => m.type))]).to.deep.equal([Tenants_2026_11_16_00_00_00, Tenants_2026_12_01_00_00_00]);
  });
});
