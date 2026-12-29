import 'mocha';
import { expect } from 'chai';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { Class } from '@spinajs/di';
import '@spinajs/log';
import { AfterDelete, AfterInsert, AfterUpdate, Connection, InsertBehaviour, Model, ModelBase, Orm, Primary } from '@spinajs/orm';
import { createTestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

const CONNECTION = 'pglite-unwritten';
const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
const CALLS: string[] = [];

@Connection(CONNECTION)
@Model('pgl_unwritten')
class PglUnwritten extends ModelBase<PglUnwritten> {
  @Primary()
  public Id: number;

  public Name: string;

  @AfterInsert() public afterInsert(): void {
    CALLS.push('afterInsert');
  }

  @AfterUpdate() public afterUpdate(): void {
    CALLS.push('afterUpdate');
  }

  @AfterDelete() public afterDelete(): void {
    CALLS.push('afterDelete');
  }
}

@Connection(CONNECTION)
@Model('pgl_unwritten_key')
class PglUnwrittenKey extends ModelBase<PglUnwrittenKey> {
  @Primary({ generated: 'assigned' })
  public Code: string;

  @AfterInsert() public afterInsert(): void {
    CALLS.push('afterInsert');
  }
}

class UnwrittenConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', SILENT);
    this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: CONNECTION }] });
  }
}

/** The after hooks a write ran; clears the list for the next one. */
function ran(): string[] {
  return CALLS.splice(0);
}

describe('PGlite after hooks of a row no statement wrote', function () {
  this.timeout(120000);

  it('run only for a row the driver counted', async () => {
    const app = await createTestApp({ configuration: UnwrittenConfiguration as Class<Configuration>, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    try {
      const orm = await app.resolve(Orm);
      const connection = orm.Connections.get(CONNECTION);
      if (connection === undefined) throw new Error('no pglite connection');
      await connection.schema().createTable('pgl_unwritten', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Name');
      });
      await connection.schema().createTable('pgl_unwritten_key', (t) => {
        t.string('Code').primaryKey();
      });
      await orm.reloadTableInfo();

      const row = new PglUnwritten({ Name: 'a' });
      await row.insert();
      await connection.del().from('pgl_unwritten').where(true);
      ran();

      row.Name = 'b';
      expect(await row.update()).to.deep.include({ RowsAffected: 0 });
      expect(await row.destroy()).to.deep.include({ RowsAffected: 0 });
      row.Name = 'c';
      await row.save();
      expect(ran()).to.deep.equal([]);

      await new PglUnwritten({ Id: 5, Name: 'x' }).insert();
      ran();
      expect(await new PglUnwritten({ Id: 5, Name: 'y' }).insert(InsertBehaviour.InsertOrIgnore)).to.deep.include({ RowsAffected: 0 });
      expect(await PglUnwritten.insert(new PglUnwritten({ Id: 5, Name: 'y' }), InsertBehaviour.InsertOrIgnore)).to.deep.include({ RowsAffected: 0 });
      expect(ran()).to.deep.equal([]);

      expect(await new PglUnwritten({ Id: 5, Name: 'z' }).insert(InsertBehaviour.InsertOrUpdate)).to.deep.include({ RowsAffected: 1 });
      expect(await new PglUnwritten({ Id: 5, Name: 'z' }).insert(InsertBehaviour.InsertOrUpdate)).to.deep.include({ RowsAffected: 1 });
      expect(ran()).to.deep.equal(['afterInsert', 'afterInsert']);

      await new PglUnwrittenKey({ Code: 'k' }).insert();
      ran();
      expect(await new PglUnwrittenKey({ Code: 'k' }).insert(InsertBehaviour.InsertOrUpdate)).to.deep.include({ RowsAffected: 0 });
      expect(ran()).to.deep.equal([]);
    } finally {
      await app.dispose();
    }
  });
});
