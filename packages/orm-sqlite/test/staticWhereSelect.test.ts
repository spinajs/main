import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { BelongsTo, Connection, Model, ModelBase, Orm, Primary, QueryContext, SingleRelation } from '@spinajs/orm';
import type { ICompilerOutput } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('sw_owner')
class SwOwner extends ModelBase<SwOwner> {
  @Primary()
  public Id: number;

  public Name: string;

  public Email: string;
}

@Connection('sqlite')
@Model('sw_folder')
class SwFolder extends ModelBase<SwFolder> {
  @Primary()
  public Id: number;

  public ParentId: number | null;

  public Name: string;

  public owner_id: number;

  @BelongsTo(SwOwner, 'owner_id', 'Id')
  public Owner: SingleRelation<SwOwner>;
}

const sql = (output: ICompilerOutput | ICompilerOutput[]): string => [output].flat().map((o) => o.expression).join('; ');

describe('sqlite static where() narrowed with select()', function () {
  this.timeout(25000);

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    const connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    await connection.executeOnDb('CREATE TABLE sw_owner (Id INTEGER PRIMARY KEY, Name TEXT NOT NULL, Email TEXT NOT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb('CREATE TABLE sw_folder (Id INTEGER PRIMARY KEY, ParentId INTEGER NULL, Name TEXT NOT NULL, owner_id INTEGER NOT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb(`INSERT INTO sw_owner VALUES (1, 'ann', 'ann@example.test')`, [], QueryContext.Insert);
    await connection.executeOnDb(`INSERT INTO sw_folder VALUES (1, NULL, 'root', 1), (2, 1, 'a', 1), (3, 1, 'b', 1), (4, 2, 'a1', 1)`, [], QueryContext.Insert);
    await orm.reloadTableInfo({ models: [SwOwner, SwFolder] });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('static where() then select() compiles only the selected column', () => {
    const expression = sql(SwFolder.where('Id', 1).select('Id').toDB());

    expect(expression).to.not.contain('*');
    expect(expression).to.match(/^SELECT `Id` FROM/);
  });

  it('static where() then select() works as a whereIn sub-select', async () => {
    const children = await SwFolder.query().whereIn('Id', SwFolder.where('ParentId', 1).select('Id'));

    expect(children.map((f) => f.Name).sort()).to.deep.eq(['a', 'b']);
  });

  it('static where() alone still selects every column', async () => {
    expect(sql(SwFolder.where('Id', 1).toDB())).to.match(/^SELECT \* FROM/);

    const [root] = await SwFolder.where('Id', 1);
    expect({ Id: root.Id, ParentId: root.ParentId, Name: root.Name, owner_id: root.owner_id }).to.deep.eq({ Id: 1, ParentId: null, Name: 'root', owner_id: 1 });
  });

  it('static where() with a belongs-to populate still selects the owner columns', async () => {
    const [folder] = await SwFolder.where('Id', 2).populate('Owner');

    const owner = folder.Owner.Value;
    expect(folder.Name).to.eq('a');
    expect({ Id: owner?.Id, Name: owner?.Name, Email: owner?.Email }).to.deep.eq({ Id: 1, Name: 'ann', Email: 'ann@example.test' });
  });
});
