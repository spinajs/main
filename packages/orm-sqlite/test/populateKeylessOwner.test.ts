import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { BelongsTo, Connection, HasMany, HasManyToMany, MetadataModel, MetadataRelation, Model, ModelBase, Orm, Primary, Relation, SingleRelation } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import sinon from 'sinon';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

@Connection('sqlite')
@Model('pko_tag')
class PkoTag extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sqlite')
@Model('pko_link')
class PkoLink extends ModelBase {
  @Primary()
  public Id: number;

  public owner_id: number;

  public tag_id: number;

  @BelongsTo('PkoOwner', 'owner_id', 'Id')
  public Owner: SingleRelation<PkoOwner>;

  @BelongsTo('PkoTag', 'tag_id', 'Id')
  public Tag: SingleRelation<PkoTag>;
}

@Connection('sqlite')
@Model('pko_child')
class PkoChild extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public owner_id: number;

  public owner_code: string;
}

@Connection('sqlite')
@Model('pko_meta')
class PkoMeta extends MetadataModel<PkoMeta> {
  public owner_id: number;
}

@Connection('sqlite')
@Model('pko_owner')
class PkoOwner extends ModelBase {
  @Primary()
  public Id: number;

  public Code: string;

  @HasMany(PkoChild, { foreignKey: 'owner_id', primaryKey: 'Id' })
  public Items: Relation<PkoChild, PkoOwner>;

  // Joined on a non-key column that is NULL for some saved owners.
  @HasMany(PkoChild, { foreignKey: 'owner_code', primaryKey: 'Code' })
  public ByCode: Relation<PkoChild, PkoOwner>;

  @HasManyToMany(PkoLink, PkoTag, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'tag_id', junctionModelSourcePk: 'owner_id' })
  public Tags: Relation<PkoTag, PkoOwner>;

  @HasMany(PkoMeta, { foreignKey: 'owner_id', primaryKey: 'Id' })
  public Metadata: MetadataRelation<PkoMeta, PkoOwner>;
}

function driver(): SqliteOrmDriver {
  return db().Connections.get('sqlite') as SqliteOrmDriver;
}

const names = (rows: Iterable<{ Name: string }>) => [...rows].map((r) => r.Name);

describe('sqlite populate() of an owner without its join value', function () {
  this.timeout(30000);

  let sent: string[];

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    const d = driver();
    await d.schema().createTable('pko_owner', (t) => {
      t.int('Id').primaryKey();
      t.string('Code');
    });
    await d.schema().createTable('pko_child', (t) => {
      t.int('Id').primaryKey();
      t.string('Name');
      t.int('owner_id');
      t.string('owner_code');
    });
    await d.schema().createTable('pko_tag', (t) => {
      t.int('Id').primaryKey();
      t.string('Name');
    });
    await d.schema().createTable('pko_link', (t) => {
      t.int('Id').primaryKey();
      t.int('owner_id');
      t.int('tag_id');
    });
    await d.schema().createTable('pko_meta', (t) => {
      t.int('Id').primaryKey();
      t.string('Key');
      t.string('Value');
      t.string('Type');
      t.int('owner_id');
    });
    await db().reloadTableInfo();
    await d.insert().into('pko_owner').values([
      { Id: 1, Code: 'A' },
      { Id: 2, Code: null },
      { Id: 0, Code: '' },
    ]);
    // `orphan` and link 2 belong to no owner; `of2` belongs to owner 2 by Id but has no code
    await d.insert().into('pko_child').values([
      { Id: 1, Name: 'own1', owner_id: 1, owner_code: 'A' },
      { Id: 2, Name: 'orphan', owner_id: null, owner_code: null },
      { Id: 3, Name: 'zero', owner_id: 0, owner_code: '' },
      { Id: 4, Name: 'of2', owner_id: 2, owner_code: null },
    ]);
    await d.insert().into('pko_tag').values([
      { Id: 1, Name: 't1' },
      { Id: 2, Name: 't2' },
    ]);
    await d.insert().into('pko_link').values([
      { Id: 1, owner_id: 1, tag_id: 1 },
      { Id: 2, owner_id: null, tag_id: 2 },
      { Id: 3, owner_id: 0, tag_id: 1 },
    ]);
    await d.insert().into('pko_meta').values([
      { Id: 1, Key: 'k', Value: 'of1', Type: 'string', owner_id: 1 },
      { Id: 2, Key: 'k', Value: 'orphan', Type: 'string', owner_id: null },
    ]);

    sent = [];
    const execute = d.execute.bind(d);
    sinon.stub(d, 'execute').callsFake((builder) => {
      const compiled = builder.toDB();
      const out = Array.isArray(compiled) ? compiled[0] : compiled;
      sent.push(`${out?.expression ?? ''} ${JSON.stringify(out?.bindings ?? [])}`);
      return execute(builder);
    });
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  describe('resolves empty and sends no statement', () => {
    it('for a has-many of a model never saved', async () => {
      const owner = new PkoOwner({ Code: 'X' });
      await owner.Items.populate();

      expect(names(owner.Items), 'members').to.deep.eq([]);
      expect(sent).to.deep.eq([]);
      expect(owner.Items.Populated).to.eq(true);
    });

    it('for a many-to-many of a model never saved', async () => {
      const owner = new PkoOwner({ Code: 'X' });
      await owner.Tags.populate();

      expect(names(owner.Tags), 'members').to.deep.eq([]);
      expect(sent).to.deep.eq([]);
      expect(owner.Tags.Populated).to.eq(true);
    });

    it('for a metadata relation of a model never saved', async () => {
      const owner = new PkoOwner({ Code: 'X' });
      await owner.Metadata.populate();

      expect(owner.Metadata).to.be.instanceOf(MetadataRelation);
      expect([...owner.Metadata].map((m) => String(m.Value)), 'members').to.deep.eq([]);
      expect(owner.Metadata.Populated).to.eq(true);
      expect(sent).to.deep.eq([]);
    });

    it('for a saved model whose relation source column is NULL', async () => {
      const owner = await PkoOwner.get(2);
      sent = [];
      await owner.ByCode.populate();

      expect(names(owner.ByCode), 'members').to.deep.eq([]);
      expect(sent).to.deep.eq([]);
    });

    it('for an owner whose join value is undefined', async () => {
      const owner = new PkoOwner({ Code: 'X' });
      owner.Id = undefined as never;
      await owner.Items.populate();
      await owner.Tags.populate();

      expect(names(owner.Items)).to.deep.eq([]);
      expect(names(owner.Tags)).to.deep.eq([]);
      expect(sent).to.deep.eq([]);
    });
  });

  describe('as before', () => {
    it('loads the members of an owner with a key', async () => {
      const owner = await PkoOwner.get(1);
      sent = [];
      await owner.Items.populate();
      await owner.ByCode.populate();
      await owner.Tags.populate();
      await owner.Metadata.populate();

      expect(names(owner.Items)).to.deep.eq(['own1']);
      expect(names(owner.ByCode)).to.deep.eq(['own1']);
      expect(names(owner.Tags)).to.deep.eq(['t1']);
      expect([...owner.Metadata].map((m) => String(m.Value))).to.deep.eq(['of1']);
      expect(sent.slice(0, 2)).to.deep.eq(['SELECT * FROM `pko_child` WHERE `owner_id` = ? [1]', 'SELECT * FROM `pko_child` WHERE `owner_code` = ? ["A"]']);
    });

    it("treats the key 0 and the code '' as values", async () => {
      const owner = await PkoOwner.get(0);
      await owner.Items.populate();
      await owner.ByCode.populate();
      await owner.Tags.populate();

      expect(names(owner.Items)).to.deep.eq(['zero']);
      expect(names(owner.ByCode)).to.deep.eq(['zero']);
      expect(names(owner.Tags)).to.deep.eq(['t1']);
    });

    it('populates the belongs-to side of a row whose foreign key is NULL with a statement, finding nothing', async () => {
      const link = await PkoLink.get(2);
      sent = [];
      await link.Owner.populate();

      expect(link.Owner.Value ?? undefined).to.eq(undefined);
      expect(sent).to.have.lengthOf(1);
      expect(sent[0]).to.contain('`Id` IS NULL');
    });

    it('populates many owners in one query as before, a NULL source column finding nothing', async () => {
      const owners = await PkoOwner.query().populate('ByCode').populate('Items').orderBy('Id');

      expect(owners.map((o: PkoOwner) => [o.Id, names(o.ByCode), names(o.Items)])).to.deep.eq([
        [0, ['zero'], ['zero']],
        [1, ['own1'], ['own1']],
        [2, [], ['of2']],
      ]);
    });
  });
});
