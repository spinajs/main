import { DI } from '@spinajs/di';
import { BelongsTo, buildModelJsonSchema, Connection, Guarded, Model, ModelBase, Primary, QueryContext, SingleRelation } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection } from './uowFixture.js';

@Connection('sqlite')
@Model('gd_user')
class GdUser extends ModelBase<GdUser> {
  @Primary()
  public Id: number;

  public Email: string;

  @Guarded()
  public RoleId: number;
}

@Connection('sqlite')
@Model('gd_role')
class GdRole extends ModelBase<GdRole> {
  @Primary()
  public Id: number;
}

@Connection('sqlite')
@Model('gd_user')
class GdMember extends ModelBase<GdMember> {
  @Primary()
  public Id: number;

  @Guarded()
  public RoleId: number;

  @BelongsTo(GdRole, 'RoleId')
  public Role: SingleRelation<GdRole>;

  public TeamId: number;

  @Guarded()
  @BelongsTo(GdRole, 'TeamId')
  public Team: SingleRelation<GdRole>;
}

@Connection('sqlite')
@Model('gd_user')
class GdStaff extends GdUser {
  @Guarded()
  public Email: string;
}

function connection(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return driver;
}

async function writes(fn: () => Promise<unknown>): Promise<unknown[][]> {
  const capture = captureStatements();
  try {
    await fn();
  } finally {
    capture.restore();
  }
  return capture.statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings]);
}

async function loadedMember(): Promise<GdMember> {
  const member = await GdMember.where('Id', 1).first();
  if (!member) {
    throw new Error('row 1 is missing');
  }
  return member;
}

async function loaded(): Promise<GdUser> {
  const user = await GdUser.where('Id', 1).first();
  if (!user) {
    throw new Error('row 1 is missing');
  }
  return user;
}

describe('fill() skips @Guarded() columns', function () {
  this.timeout(30000);

  before(() => {
    registerUowConnection();
  });

  beforeEach(async () => {
    await bootUow();
    await connection()
      .schema()
      .createTable('gd_user', (table) => {
        table.int('Id').primaryKey();
        table.string('Email', 64);
        table.int('RoleId');
        table.int('TeamId');
      });
    await connection()
      .schema()
      .createTable('gd_role', (table) => {
        table.int('Id').primaryKey();
      });
    await db().reloadTableInfo();
    await GdUser.insert({ Id: 1, Email: 'a@b.c', RoleId: 5 });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('fill(data) does not take a guarded column', () => {
    const user = new GdUser();
    user.fill({ Email: 'x', RoleId: 1 });

    expect(user.Email).to.equal('x');
    expect(user.RoleId).to.be.null;
  });

  it('update(data) does not write a guarded column from the data', async () => {
    const user = await loaded();

    expect(await writes(() => user.update(JSON.parse('{"Email":"x@y.z","RoleId":1}')))).to.deep.equal([['UPDATE `gd_user` SET `Email` = ? WHERE `Id` = ?', ['x@y.z', 1]]]);
  });

  it('the constructor does not take a guarded column', () => {
    expect(new GdUser({ Email: 'x', RoleId: 1 }).RoleId).to.be.null;
  });

  it('fill(data, { withGuarded: true }) takes it', () => {
    const user = new GdUser();
    user.fill({ RoleId: 1 }, { withGuarded: true });

    expect(user.RoleId).to.equal(1);
  });

  it('an assignment still writes it', async () => {
    const user = await loaded();
    user.RoleId = 2;

    expect(await writes(() => user.update())).to.deep.equal([['UPDATE `gd_user` SET `RoleId` = ? WHERE `Id` = ?', [2, 1]]]);
  });

  it('a subclass adds to the guarded columns of its parent without changing the parent', () => {
    const staff = new GdStaff();
    staff.fill({ Email: 'x', RoleId: 1 });
    const user = new GdUser();
    user.fill({ Email: 'x' });

    expect(staff.Email).to.be.null;
    expect(staff.RoleId).to.be.null;
    expect(user.Email).to.equal('x');
  });

  it('the request schema leaves a guarded column out, the response schema keeps it', () => {
    const descriptor = new GdUser().ModelDescriptor!;
    const request = buildModelJsonSchema(descriptor, 'request') as { properties: Record<string, unknown> };
    const response = buildModelJsonSchema(descriptor, 'response') as { properties: Record<string, unknown> };

    expect(request.properties).to.not.have.property('RoleId');
    expect(response.properties).to.have.property('RoleId');
  });

  it('update(data) does not write a guarded foreign key through its belongs-to relation', async () => {
    const member = await loadedMember();

    expect(await writes(() => member.update(JSON.parse('{"Role":{"Id":1}}')))).to.deep.equal([]);
    expect((await loadedMember()).RoleId).to.equal(5);
  });

  it('fill(data, { withGuarded: true }) writes a guarded foreign key through its belongs-to relation', async () => {
    const member = await loadedMember();
    member.fill(JSON.parse('{"Role":{"Id":1}}'), { withGuarded: true });

    expect(await writes(() => member.update())).to.deep.equal([['UPDATE `gd_user` SET `RoleId` = ? WHERE `Id` = ?', [1, 1]]]);
  });

  it('fill(data) does not take a guarded relation', async () => {
    const member = await loadedMember();
    member.fill(JSON.parse('{"Team":{"Id":1}}'));

    expect(await writes(() => member.update())).to.deep.equal([]);
    expect(member.Team.Value).to.be.undefined;
  });

  it('fill(data, { withGuarded: true }) takes a guarded relation', async () => {
    const member = await loadedMember();
    member.fill(JSON.parse('{"Team":{"Id":1}}'), { withGuarded: true });

    expect(member.Team.Value?.Id).to.equal(1);
    expect(await writes(() => member.update())).to.deep.equal([['UPDATE `gd_user` SET `TeamId` = ? WHERE `Id` = ?', [1, 1]]]);
  });
});
