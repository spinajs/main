import * as chai from 'chai';
import 'mocha';

import { bootDb } from '../support/db.js';
import type { TestDb } from '../support/db.js';

const expect = chai.expect;

describe('db.Aliases.authz default', function () {
  this.timeout(60000);

  let db: TestDb | undefined;

  after(async () => {
    await db?.dispose();
  });

  it('reaches a booted ORM from the package config of @spinajs/authz-orm', async function () {
    db = await bootDb(this, 'sqlite', 'alias_default');
    expect(db.orm.Connections.get('authz')).to.equal(db.driver);
  });
});
