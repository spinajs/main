import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Orm, Primary, Uuid } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

@Connection('sqlite')
@Model('uuid_out_doc')
class UuidOutDoc extends ModelBase {
  @Primary()
  public Id: number;

  @Uuid()
  public Ref: string;
}

const REF = '0f8fad5b-d9cb-469f-a165-70867728950e';

function driver(): SqliteOrmDriver {
  return db().Connections.get('sqlite') as SqliteOrmDriver;
}

async function raw(id: number): Promise<unknown> {
  const row = (await driver().select().from('uuid_out_doc').where('Id', id).first()) as { Ref: unknown };
  return row.Ref;
}

describe('sqlite @Uuid dehydrate', function () {
  this.timeout(10000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await driver()
      .schema()
      .createTable('uuid_out_doc', (table) => {
        table.int('Id').primaryKey();
        table.uuid('Ref');
      });
    await db().reloadTableInfo();
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('dehydrate() and toJSON() emit the dashed text, not a Buffer', () => {
    const doc = new UuidOutDoc({ Id: 1, Ref: REF });

    expect(doc.dehydrate().Ref).to.equal(REF);
    expect((JSON.parse(JSON.stringify(doc)) as { Ref: unknown }).Ref).to.equal(REF);
  });

  it('a loaded row dehydrates to the dashed text', async () => {
    await new UuidOutDoc({ Id: 2, Ref: REF }).insert();

    expect((await UuidOutDoc.where('Id', 2).first()).dehydrate().Ref).to.equal(REF);
  });

  it('a model holding the 16 bytes dehydrates to the dashed text', () => {
    const doc = new UuidOutDoc({ Id: 3 });
    doc.Ref = Buffer.from(REF.replace(/-/g, ''), 'hex') as unknown as string;

    expect(doc.dehydrate().Ref).to.equal(REF);
  });

  it('fill() reads the dashed text back', () => {
    const doc = new UuidOutDoc();
    doc.fill({ Id: 4, Ref: REF });

    expect(doc.Ref).to.equal(REF);
  });

  it('a statement still writes the 16 bytes', async () => {
    await new UuidOutDoc({ Id: 5, Ref: REF }).insert();

    const stored = await raw(5);
    expect(Buffer.isBuffer(stored)).to.equal(true);
    expect((stored as Buffer).toString('hex')).to.equal(REF.replace(/-/g, ''));
  });
});
