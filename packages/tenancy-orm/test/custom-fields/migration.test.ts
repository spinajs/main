import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { NotSupported } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';

import { TenancyCustomFields_2027_01_01_00_00_00 } from '../../src/custom-fields/index.js';
import { bootApp } from '../support/app.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('the custom fields tenancy migration', function () {
  this.timeout(30_000);
  let app: TestApp;
  let driver: OrmDriver;

  before(async () => {
    app = await bootApp();
    const connection = (await app.resolve(Orm)).Connections.get('default');
    if (connection === undefined) throw new Error('no connection default');
    driver = connection;
  });

  after(async () => {
    await app?.dispose();
  });

  it('gives the definitions a nullable tenant column', async () => {
    const column = (await driver.schema().tableInfo('custom_field_definitions')).find((c) => c.Name === 'tenant_id');
    expect(column?.Nullable).to.eq(true);
  });

  it('lets two tenants hold the same field key, and one tenant only once', async () => {
    const insert = (tenant: string) =>
      driver.schema().raw(
        `INSERT INTO custom_field_definitions (tenant_id, "Entity", "Key", "Type", "Labels", "Required", "Filterable", "Sortable", "Searchable", "Position", "Revision", "CreatedAt")
         VALUES ('${tenant}', 'tc_customers', 'color', 'string', '{}', 0, 0, 0, 0, 1, 1, CURRENT_TIMESTAMP)`,
      );
    await insert('t1');
    await insert('t2');
    await expect(insert('t1')).to.be.rejected;
  });

  it('cannot be undone', async () => {
    await expect(new TenancyCustomFields_2027_01_01_00_00_00().down()).to.be.rejectedWith(NotSupported);
  });
});
