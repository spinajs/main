import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Primary, QueryContext } from '@spinajs/orm';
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

describe('hydrate() never writes a member of the model', function () {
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

    item.hydrate(body('{"__snapshot__":null,"Note":"x"}'));

    expect(item.IsNew).to.equal(false);
    expect(item.changeSet().map((c) => c.Column)).to.deep.equal(['Note']);
    expect(await writes(() => item.update())).to.deep.equal(noteOnly);
  });

  it('_container in the data leaves the model working', async () => {
    const item = await loaded();

    item.hydrate(body('{"_container":"x","Note":"x"}'));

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

    item.hydrate(body('{"update":"x","changeSet":"x","summary":"x","Note":"x"}'));

    expect(item.summary()).to.equal('1 a');
    expect(item.changeSet().map((c) => c.Column)).to.deep.equal(['Note']);
    expect(await writes(() => item.update())).to.deep.equal(noteOnly);
  });

  it('a read-only accessor in the data is skipped, not thrown on', async () => {
    const item = await loaded();

    item.hydrate(body('{"IsDirty":false,"IsNew":true,"ModelDescriptor":"x","Label":"x","Note":"x"}'));

    expect(item.IsDirty).to.equal(true);
    expect(item.IsNew).to.equal(false);
    expect(item.Label).to.equal('label a');
    expect(await writes(() => item.update())).to.deep.equal(noteOnly);
  });

  it('toJSON in the data keeps JSON.stringify() of the model to its columns', async () => {
    const item = await loaded();

    item.hydrate(body('{"toJSON":"x"}'));

    expect(JSON.parse(JSON.stringify(item))).to.deep.equal({ Id: 1, Name: 'a', Note: 'n' });
  });

  it('__proto__ in the data does not change the class of the model', async () => {
    const item = await loaded();

    item.hydrate(body('{"__proto__":{"Note":"from the prototype"},"Note":"x"}'));

    expect(item).to.be.instanceOf(HyItem);
    expect(await writes(() => item.update())).to.deep.equal(noteOnly);
  });

  it('constructor in the data does not detach the model from its descriptor', async () => {
    const item = await loaded();

    item.hydrate(body('{"constructor":"x","Note":"x"}'));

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

  it('every own property ModelBase creates on a loaded model starts with an underscore', async () => {
    const item = await loaded();
    const data = new Set([...item.ModelDescriptor!.Columns.map((c) => c.Name), ...item.ModelDescriptor!.Relations.keys()]);
    expect(Reflect.ownKeys(item).filter((k) => typeof k === 'string' && !data.has(k) && !k.startsWith('_'))).to.deep.equal([]);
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

    it('a non-enumerable value', async () => {
      const item = await loaded();
      Object.defineProperty(item, 'Grants', { configurable: true, writable: true, enumerable: false, value: ['read'] });

      item.hydrate(body('{"Grants":["read","delete"]}'));

      expect(Reflect.get(item, 'Grants')).to.deep.equal(['read']);
    });

    it('an accessor', async () => {
      const item = await loaded();
      let grants = ['read'];
      Object.defineProperty(item, 'Grants', {
        configurable: true,
        enumerable: true,
        get: () => grants,
        set: (value: string[]) => (grants = value),
      });

      item.hydrate(body('{"Grants":["read","delete"]}'));

      expect(grants).to.deep.equal(['read']);
    });

    it('an enumerable property holding a function', async () => {
      const item = await loaded();
      Reflect.set(item, 'describe', () => 'item 1');

      item.hydrate(body('{"describe":"x"}'));

      expect(typeof Reflect.get(item, 'describe')).to.equal('function');
    });
  });

  describe('data that is not a member still lands', () => {
    it('a key the model has no member for', async () => {
      const item = await loaded();

      item.hydrate(body('{"Extra":1,"_extra":2,"prototype":"x"}'));

      expect([Reflect.get(item, 'Extra'), Reflect.get(item, '_extra'), Reflect.get(item, 'prototype')]).to.deep.equal([1, 2, 'x']);
      expect(item.IsDirty).to.equal(false);
    });

    it('a writable accessor the model declares', async () => {
      const item = await loaded();

      item.hydrate(body('{"Title":"z!"}'));

      expect(item.Name).to.equal('z');
      expect(await writes(() => item.update())).to.deep.equal([['UPDATE `hy_item` SET `Name` = ? WHERE `Id` = ?', ['z', 1]]]);
    });

    it('a property the application set before', async () => {
      const item = await loaded();
      Reflect.set(item, 'Extra', 'before');

      item.hydrate(body('{"Extra":"after"}'));

      expect(Reflect.get(item, 'Extra')).to.equal('after');
    });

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
