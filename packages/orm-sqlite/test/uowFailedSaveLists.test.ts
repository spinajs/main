import { AfterInsert, AfterUpdate, Connection, HasMany, Model, ModelBase, OrphanPolicy, Primary, QueryContext, Relation } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import type { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('fl_line')
class FlLine extends ModelBase<FlLine> {
  @Primary()
  public Id: number;

  public Text: string;

  public owner_id: number;
}

@Connection('sqlite')
@Model('fl_owner')
class FlOwner extends ModelBase<FlOwner> {
  @Primary()
  public Id: number;

  public Name: string;

  @HasMany(FlLine, { foreignKey: 'owner_id', orphan: OrphanPolicy.Delete })
  public Lines: Relation<FlLine, FlOwner>;

  /** What the row hooks do to the list before the save goes on. */
  public static OnWrite: (owner: FlOwner) => Promise<void> = () => Promise.resolve();

  @AfterInsert()
  @AfterUpdate()
  public async written(): Promise<void> {
    await FlOwner.OnWrite(this);
  }
}

async function run(sql: string): Promise<void> {
  const driver = db().Connections.get('sqlite') as SqliteOrmDriver;
  await driver.executeOnDb(sql, [], QueryContext.Schema);
}

async function addLog(owner: FlOwner): Promise<void> {
  const line = new FlLine({ Text: `log ${owner.Name}`, owner_id: owner.Id });
  await line.insert();
  owner.Lines.push(line);
}

const stored = async () => (await rows<Record<string, unknown>>('fl_line')).map((r) => `${String(r.owner_id)}:${String(r.Text)}`).sort();
const texts = (owner: FlOwner) => owner.Lines.map((line) => line.Text);

describe('sqlite: the to-many lists of a model whose save() failed', () => {
  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE fl_owner (Id INTEGER PRIMARY KEY, Name TEXT NOT NULL)');
    await run('CREATE TABLE fl_line (Id INTEGER PRIMARY KEY, Text TEXT NOT NULL, owner_id INTEGER NOT NULL)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    await run('DELETE FROM fl_line');
    await run('DELETE FROM fl_owner');
    await run("INSERT INTO fl_owner (Id, Name) VALUES (1, 'acme')");
    await run("INSERT INTO fl_line (Id, Text, owner_id) VALUES (1, 'a', 1), (2, 'b', 1)");
  });

  afterEach(() => {
    FlOwner.OnWrite = () => Promise.resolve();
  });

  async function failSave(owner: FlOwner, hook: (owner: FlOwner) => Promise<void>): Promise<void> {
    FlOwner.OnWrite = async (written) => {
      await hook(written);
      throw new Error('a later step failed');
    };
    await expect(owner.save()).to.be.rejectedWith('a later step failed');
    FlOwner.OnWrite = addLog;
  }

  it('a repeat leaves the rows of another owner alone, which got the keys of the rolled-back ones', async () => {
    const owner = new FlOwner({ Name: 'bolt' });
    await failSave(owner, addLog);

    await run("INSERT INTO fl_owner (Id, Name) VALUES (5, 'cord')");
    await run("INSERT INTO fl_line (Text, owner_id) VALUES ('mine', 5), ('mine too', 5)");
    await owner.save();

    expect(await stored()).to.deep.eq(['1:a', '1:b', '5:mine', '5:mine too', `${owner.Id}:log bolt`].sort());
  });

  it('a list changed by the caller keeps those changes, and a repeat writes them', async () => {
    const owner = await FlOwner.where({ Id: 1 }).populate('Lines').firstOrFail();
    const added = new FlLine({ Text: 'c' });
    owner.Lines.remove((line) => line.Text === 'a');
    owner.Lines.push(added);
    owner.Name = 'acme 2';
    await failSave(owner, async (written) => {
      await addLog(written);
      written.Lines.remove((line) => line.Text === 'b');
    });
    expect(texts(owner)).to.deep.eq(['b', 'c']);
    expect(owner.Lines[1]).to.eq(added);
    expect(await stored()).to.deep.eq(['1:a', '1:b']);

    await owner.save();
    expect(await stored()).to.deep.eq(['1:b', '1:c', '1:log acme 2']);
  });

  it('a list the hook loaded is empty and not loaded again, and a repeat deletes none of its rows', async () => {
    const owner = await FlOwner.getOrFail(1);
    owner.Name = 'acme 2';
    await failSave(owner, (written) => written.Lines.populate());
    expect(owner.Lines.Populated).to.eq(false);
    expect(texts(owner)).to.deep.eq([]);

    await owner.save();
    expect(await stored()).to.deep.eq(['1:a', '1:b', '1:log acme 2']);
  });
});
