import { DI } from '@spinajs/di';
// Relation as a value: the relation property's design:type is how the model constructs its list.
import { BelongsTo, Connection, extractModelDescriptor, HasManyToMany, Model, ModelBase, Primary, QueryContext, Relation } from '@spinajs/orm';
import type { SingleRelation } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows } from './uowFixture.js';
import type { ICapturedStatement } from './uowFixture.js';

const expect = chai.expect;

@Connection('sqlite')
@Model('ko_member')
class KoMember extends ModelBase<KoMember> {
  @Primary()
  public Id: number;
}

@Connection('sqlite')
@Model('ko_link')
class KoLink extends ModelBase<KoLink> {
  @Primary()
  public Id: number;

  public team_id: number;

  public member_id: number;

  @BelongsTo('KoTeam', 'team_id', 'Id')
  public Team: SingleRelation<KoTeam>;

  @BelongsTo(KoMember, 'member_id', 'Id')
  public Member: SingleRelation<KoMember>;
}

// The many-to-many's foreign key is the target's key column, `Id`, which is also this model's key.
@Connection('sqlite')
@Model('ko_team')
class KoTeam extends ModelBase<KoTeam> {
  @Primary()
  public Id: number;

  public Name: string;

  @HasManyToMany(KoLink, KoMember, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'member_id', junctionModelSourcePk: 'team_id' })
  public Members: Relation<KoMember, KoTeam>;
}

@Connection('sqlite')
@Model('ko_group')
class KoGroup extends ModelBase<KoGroup> {
  @Primary()
  public Id: number;

  @HasManyToMany(KoLink, KoMember, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'member_id', junctionModelSourcePk: 'team_id' })
  public Members: Relation<KoMember, KoGroup>;
}

// Shares its key with KoMember: the database flags `Id` as a foreign key column, whatever the relations say.
@Connection('sqlite')
@Model('ko_profile')
class KoProfile extends ModelBase<KoProfile> {
  @Primary()
  public Id: number;

  @HasManyToMany(KoLink, KoMember, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'member_id', junctionModelSourcePk: 'team_id' })
  public Members: Relation<KoMember, KoProfile>;
}

async function run(sql: string): Promise<void> {
  const connection = db().Connections.get('sqlite');
  if (!(connection instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  await connection.executeOnDb(sql, [], QueryContext.Schema);
}

const writes = (statements: ICapturedStatement[]) => statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings]);

async function writesOf(fn: () => PromiseLike<unknown>) {
  const capture = captureStatements();
  try {
    await fn();
    return writes(capture.statements);
  } finally {
    capture.restore();
  }
}

describe('sqlite insert of a model whose key column is also a many-to-many foreign key name', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE ko_member (Id INTEGER PRIMARY KEY)');
    await run('CREATE TABLE ko_team (Id INTEGER PRIMARY KEY, Name TEXT NULL)');
    await run('CREATE TABLE ko_group (Id INTEGER PRIMARY KEY)');
    await run('CREATE TABLE ko_profile (Id INTEGER PRIMARY KEY REFERENCES ko_member(Id))');
    await run('CREATE TABLE ko_link (Id INTEGER PRIMARY KEY, team_id INTEGER NOT NULL, member_id INTEGER NOT NULL)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['ko_member', 'ko_team', 'ko_group', 'ko_profile', 'ko_link']) {
      await run(`DELETE FROM ${table}`);
    }
  });

  after(() => {
    DI.clearCache();
  });

  it('flags as a foreign key only the columns a @BelongsTo writes', () => {
    const flagged = (model: typeof KoTeam | typeof KoLink | typeof KoProfile) => (extractModelDescriptor(model)?.Columns ?? []).filter((c) => c.IsForeignKey).map((c) => c.Name);

    expect(flagged(KoTeam)).to.deep.eq([]);
    expect(flagged(KoLink)).to.deep.eq(['team_id', 'member_id']);
    expect(flagged(KoProfile), 'from the constraint').to.deep.eq(['Id']);
  });

  it('insert() of a model with only its key writes the key', async () => {
    expect(await writesOf(() => new KoGroup({ Id: 5 }).insert())).to.deep.eq([['INSERT INTO `ko_group` (`Id`) VALUES (?)  RETURNING `Id`', [5]]]);
    expect(await rows('ko_group')).to.deep.eq([{ Id: 5 }]);
  });

  it('insert() writes a key that the database knows as a foreign key', async () => {
    await new KoMember({ Id: 5 }).insert();

    expect(await writesOf(() => new KoProfile({ Id: 5 }).insert())).to.deep.eq([['INSERT INTO `ko_profile` (`Id`) VALUES (?)  RETURNING `Id`', [5]]]);
    expect(await rows('ko_profile')).to.deep.eq([{ Id: 5 }]);
  });

  it('insert() writes the key it was given', async () => {
    expect(await writesOf(() => new KoTeam({ Id: 5, Name: 'a' }).insert())).to.deep.eq([['INSERT INTO `ko_team` (`Id`,`Name`) VALUES (?,?)  RETURNING `Id`', [5, 'a']]]);
    expect(await rows('ko_team')).to.deep.eq([{ Id: 5, Name: 'a' }]);
  });

  it('the static insert() of a model and save() write the key they were given', async () => {
    await KoTeam.insert(new KoTeam({ Id: 6, Name: 'b' }));
    await new KoTeam({ Id: 7, Name: 'c' }).save();

    expect(await rows('ko_team')).to.deep.eq([
      { Id: 6, Name: 'b' },
      { Id: 7, Name: 'c' },
    ]);
  });

  it('a model without a key value still gets the generated one', async () => {
    const team = new KoTeam({ Name: 'd' });
    await team.insert();

    expect(team.Id).to.eq(1);
    expect(await rows('ko_team')).to.deep.eq([{ Id: 1, Name: 'd' }]);
  });
});
