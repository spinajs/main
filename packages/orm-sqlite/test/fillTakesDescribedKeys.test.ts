import { DI } from '@spinajs/di';
import { BelongsTo, Connection, Json, Model, ModelBase, Primary, QueryContext, SingleRelation, Version } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows, UowClient, UowOrder } from './uowFixture.js';

const expect = chai.expect;

@Connection('sqlite')
@Model('hy_item')
class HyItem extends ModelBase<HyItem> {
  @Primary()
  public Id: number;

  public Name: string;

  public Note: string;

  public get Title(): string {
    return `${this.Name}!`;
  }

  public set Title(value: string) {
    this.Name = value.replace(/!$/, '');
  }

  public get Label(): string {
    return `label ${this.Name}`;
  }

  public summary(): string {
    return `${this.Id} ${this.Name}`;
  }
}

// No migration creates hy_untabled or hy_untabled_pair: the Orm reads both as missing.
@Connection('sqlite')
@Model('hy_untabled')
class HyUntabled extends ModelBase<HyUntabled> {
  @Primary()
  public Id: string;

  @Version()
  public Rev: number;

  @Json()
  public Meta: unknown;

  @BelongsTo(HyItem)
  public Item: SingleRelation<HyItem>;

  public Name: string;
}

@Connection('sqlite')
@Model('hy_untabled_pair')
class HyUntabledPair extends ModelBase<HyUntabledPair> {
  @Primary()
  public TenantId: string;

  @Primary()
  public Code: string;
}

function connection(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return driver;
}

/** A request body: the keys a client chose, `__proto__` included, as JSON.parse() gives them. */
function body(json: string): Partial<HyItem> {
  return JSON.parse(json) as Partial<HyItem>;
}

async function loaded(): Promise<HyItem> {
  const item = await HyItem.where('Id', 1).first();
  if (!item) {
    throw new Error('row 1 is missing');
  }
  return item;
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

const noteOnly = [['UPDATE `hy_item` SET `Note` = ? WHERE `Id` = ?', ['x', 1]]];

describe('fill() takes only the columns and relations of the model', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await connection().executeOnDb('CREATE TABLE hy_item (Id INTEGER PRIMARY KEY, Name TEXT NULL, Note TEXT NULL)', [], QueryContext.Schema);
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    await connection().executeOnDb('DELETE FROM hy_item', [], QueryContext.Delete);
    await connection().executeOnDb("INSERT INTO hy_item VALUES (1, 'a', 'n'), (2, 'b', 'm')", [], QueryContext.Insert);
  });

  after(() => {
    DI.clearCache();
  });

  it('__snapshot__ in the data leaves the change tracking of a loaded model alone', async () => {
    const item = await loaded();

    item.fill(body('{"__snapshot__":null,"Note":"x"}'));

    expect(item.IsNew).to.equal(false);
    expect(item.changeSet().map((c) => c.Column)).to.deep.equal(['Note']);
    expect(await writes(() => item.update())).to.deep.equal(noteOnly);
  });

  it('_container in the data leaves the model working', async () => {
    const item = await loaded();

    item.fill(body('{"_container":"x","Note":"x"}'));

    expect(await writes(() => item.update())).to.deep.equal(noteOnly);
  });

  it('PrimaryKeyValue in update(values) does not redirect the UPDATE to another row', async () => {
    const item = await loaded();

    expect(await writes(() => item.update(body('{"PrimaryKeyValue":2,"Note":"x"}')))).to.deep.equal(noteOnly);
    expect(await rows('hy_item')).to.deep.equal([
      { Id: 1, Name: 'a', Note: 'x' },
      { Id: 2, Name: 'b', Note: 'm' },
    ]);
  });

  it('a method name in the data keeps the method, of ModelBase and of the model', async () => {
    const item = await loaded();

    item.fill(body('{"update":"x","changeSet":"x","summary":"x","Note":"x"}'));

    expect(item.summary()).to.equal('1 a');
    expect(item.changeSet().map((c) => c.Column)).to.deep.equal(['Note']);
    expect(await writes(() => item.update())).to.deep.equal(noteOnly);
  });

  it('a read-only accessor in the data is skipped, not thrown on', async () => {
    const item = await loaded();

    item.fill(body('{"IsDirty":false,"IsNew":true,"ModelDescriptor":"x","Label":"x","Note":"x"}'));

    expect(item.IsDirty).to.equal(true);
    expect(item.IsNew).to.equal(false);
    expect(item.Label).to.equal('label a');
    expect(await writes(() => item.update())).to.deep.equal(noteOnly);
  });

  it('toJSON in the data keeps JSON.stringify() of the model to its columns', async () => {
    const item = await loaded();

    item.fill(body('{"toJSON":"x"}'));

    expect(JSON.parse(JSON.stringify(item))).to.deep.equal({ Id: 1, Name: 'a', Note: 'n' });
  });

  it('__proto__ in the data does not change the class of the model', async () => {
    const item = await loaded();

    item.fill(body('{"__proto__":{"Note":"from the prototype"},"Note":"x"}'));

    expect(item).to.be.instanceOf(HyItem);
    expect(await writes(() => item.update())).to.deep.equal(noteOnly);
  });

  it('constructor in the data does not detach the model from its descriptor', async () => {
    const item = await loaded();

    item.fill(body('{"constructor":"x","Note":"x"}'));

    expect(item.constructor).to.equal(HyItem);
    expect(await writes(() => item.update())).to.deep.equal(noteOnly);
  });

  it('new Model(data) and Model.create(data) skip the same keys', async () => {
    const created = await HyItem.create(body('{"Id":3,"Name":"c","update":"x","_container":"x","constructor":"x"}'));
    const fresh = new HyItem(body('{"Id":4,"Name":"d","__snapshot__":{"Columns":{}},"summary":"x"}'));

    expect(typeof created.update).to.equal('function');
    expect(fresh.IsNew).to.equal(true);
    expect(fresh.summary()).to.equal('4 d');
    await fresh.insert();
    expect((await rows<{ Id: number }>('hy_item')).map((r) => r.Id)).to.deep.equal([1, 2, 3, 4]);
  });

  describe('a member a package put on the instance', () => {
    // the way authz-orm's withAccess() overrides dehydrate() on each row it loads
    it('a non-enumerable method', async () => {
      const item = await loaded();
      const dehydrate = item.dehydrate.bind(item);
      Object.defineProperty(item, 'dehydrate', { configurable: true, writable: true, enumerable: false, value: () => ({ ...dehydrate(), Extra: 1 }) });

      await item.update(body('{"dehydrate":"x","Note":"x"}'));

      expect(JSON.parse(JSON.stringify(item))).to.deep.equal({ Id: 1, Name: 'a', Note: 'x', Extra: 1 });
    });
  });

  describe('keys fill() drops', () => {
    it('a key the model has no member for', async () => {
      const item = await loaded();
      item.fill(body('{"Extra":1,"_extra":2,"prototype":"x","Note":"x"}'));

      expect(Reflect.get(item, 'Extra')).to.be.undefined;
      expect(Reflect.get(item, '_extra')).to.be.undefined;
      expect(Object.prototype.hasOwnProperty.call(item, 'prototype')).to.equal(false);
      expect(await writes(() => item.update())).to.deep.equal(noteOnly);
    });

    it('a writable accessor the model declares', async () => {
      const item = await loaded();
      item.fill(body('{"Title":"z!"}'));

      expect(item.Name).to.equal('a');
      expect(await writes(() => item.update())).to.deep.equal([]);
    });
  });

  describe('every entry point of application data drops the same keys', () => {
    const extra = '{"Id":4,"Name":"d","Extra":1,"__snapshot__":{"Columns":{}},"summary":"x"}';

    it('new Model(data)', () => {
      const fresh = new HyItem(body(extra));
      expect(fresh.IsNew).to.equal(true);
      expect(Reflect.get(fresh, 'Extra')).to.be.undefined;
      expect(typeof fresh.summary).to.equal('function');
    });

    it('Model.create(data)', async () => {
      const created = await HyItem.create(body(extra));
      expect(Reflect.get(created, 'Extra')).to.be.undefined;
      expect((await HyItem.where('Id', 4).first())?.Name).to.equal('d');
    });

    it('Model.getOrNew(data)', async () => {
      const made = await HyItem.getOrNew(body('{"Id":5,"Name":"e","Extra":1}'));
      expect(Reflect.get(made, 'Extra')).to.be.undefined;
    });

    it('update(data)', async () => {
      const item = await loaded();
      expect(await writes(() => item.update(body('{"Extra":1,"PrimaryKeyValue":2,"Note":"x"}')))).to.deep.equal(noteOnly);
      expect(Reflect.get(item, 'Extra')).to.be.undefined;
    });
  });

  describe('a model without a reflected table takes what its decorators declare', () => {
    it('the primary key', () => {
      expect(HyUntabled.getModelDescriptor().TableMissing).to.equal(true);

      const fresh = new HyUntabled({ Id: 'x' });

      expect(fresh.Id).to.equal('x');
      expect(fresh.PrimaryKeyValue).to.equal('x');
    });

    it('every column of a composite primary key', () => {
      const fresh = new HyUntabledPair({ TenantId: 't', Code: 'c' });

      expect([fresh.TenantId, fresh.Code]).to.deep.equal(['t', 'c']);
    });

    it('the @Version(), converter and belongs-to foreign key columns, but not an undeclared key', () => {
      const fresh = new HyUntabled(JSON.parse('{"Id":"x","Rev":2,"Meta":{"a":1},"item_id":1,"Name":"n","Extra":1}') as Partial<HyUntabled>);

      expect([fresh.Rev, fresh.Meta, Reflect.get(fresh, 'item_id')]).to.deep.equal([2, { a: 1 }, 1]);
      expect(fresh.Name).to.be.undefined;
      expect(Reflect.get(fresh, 'Extra')).to.be.undefined;
    });

    it('a model the database has answered for keeps its key', () => {
      const fresh = new HyUntabled({ Id: 'x' });
      fresh.takeSnapshot();

      fresh.fill({ Id: 'y' });

      expect(fresh.PrimaryKeyValue).to.equal('x');
    });
  });

  describe('a database row keeps its extras ( hydrate() )', () => {
    it('a selectCondition() alias', async () => {
      const items = await HyItem.query().select('Id').selectCondition('isA', function () {
        this.where('Name', 'a');
      });

      expect(items.map((i) => [i.Id, Reflect.get(i, 'isA') as unknown])).to.deep.equal([
        [1, true],
        [2, false],
      ]);
    });

    it('a column of a joined table', async () => {
      await UowClient.insert({ Name: 'acme' });
      await UowOrder.insert({ Total: 10, client_id: 1 });

      const orders = await UowOrder.query().leftJoin<UowClient>(
        UowClient,
        function () {
          this.where('Name', 'acme');
        },
        function () {
          this.select('Name', 'ClientName');
        },
      );

      expect(orders.map((o) => Reflect.get(o, 'ClientName') as unknown)).to.deep.equal(['acme']);
    });
  });
});
