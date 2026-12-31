import 'mocha';
import { expect } from 'chai';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { Class } from '@spinajs/di';
import '@spinajs/log';
import { Connection, Model, ModelBase, Orm, Primary } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

const CONNECTION = 'pglite-insert-or-update';
const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

@Connection(CONNECTION)
@Model('pgl_iou_assigned')
class PglAssigned extends ModelBase<PglAssigned> {
  @Primary({ generated: 'assigned' })
  public Code: string;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_iou_uuid')
class PglUuid extends ModelBase<PglUuid> {
  @Primary({ generated: 'uuid' })
  public Id: string;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_iou_auto')
class PglAuto extends ModelBase<PglAuto> {
  @Primary()
  public Id: number;

  public Name: string;
}

class InsertOrUpdateConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', SILENT);
    this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: CONNECTION }] });
  }
}

describe('PGlite insertOrUpdate() of a new model', function () {
  this.timeout(120000);

  let app: TestApp;
  let connection: OrmDriver;

  const stored = async (table: string): Promise<unknown> => await connection.select().from(table).asRaw();

  before(async () => {
    app = await createTestApp({ configuration: InsertOrUpdateConfiguration as Class<Configuration>, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    const orm = await app.resolve(Orm);
    const driver = orm.Connections.get(CONNECTION);
    if (driver === undefined) throw new Error('no pglite connection');
    connection = driver;
    await connection.schema().createTable('pgl_iou_assigned', (t) => {
      t.string('Code').primaryKey();
      t.string('Name');
    });
    await connection.schema().createTable('pgl_iou_uuid', (t) => {
      t.string('Id').primaryKey();
      t.string('Name');
    });
    await connection.schema().createTable('pgl_iou_auto', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Name');
    });
    await orm.reloadTableInfo();
  });

  after(async () => {
    await app?.dispose();
  });

  it('an assigned key: inserted without a row, updated with one, also when nothing differs', async () => {
    const model = new PglAssigned({ Code: 'k', Name: 'x' });
    expect(await model.insertOrUpdate()).to.deep.include({ RowsAffected: 1 });
    expect([model.IsNew, model.IsDirty]).to.deep.equal([false, false]);

    for (const Name of ['x', 'y']) {
      expect(await new PglAssigned({ Code: 'k', Name }).insertOrUpdate()).to.deep.include({ RowsAffected: 1 });
      expect(await stored('pgl_iou_assigned')).to.deep.equal([{ Code: 'k', Name }]);
    }
  });

  it('a uuid key made by the constructor is inserted', async () => {
    const model = new PglUuid({ Name: 'x' });

    await model.insertOrUpdate();

    expect(await stored('pgl_iou_uuid')).to.deep.equal([{ Id: model.Id, Name: 'x' }]);
  });

  it('an auto-increment key without a row is inserted; a loaded model whose row is gone is not', async () => {
    await new PglAuto({ Id: 7, Name: 'x' }).insertOrUpdate();
    expect(await stored('pgl_iou_auto')).to.deep.equal([{ Id: 7, Name: 'x' }]);

    const loaded = await PglAuto.getOrFail(7);
    await connection.del().from('pgl_iou_auto').where(true);
    loaded.Name = 'y';

    expect(await loaded.insertOrUpdate()).to.deep.include({ RowsAffected: 0 });
    expect(await stored('pgl_iou_auto')).to.deep.equal([]);
  });
});
