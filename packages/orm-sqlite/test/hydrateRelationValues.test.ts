import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { OrmException, QueryContext } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import { bootUow, captureStatements, registerUowConnection, rows, UowClient, UowOrder } from './uowFixture.js';

const expect = chai.expect;

/** A request body as JSON.parse() gives it. */
function body(json: string): Partial<UowOrder> {
  return JSON.parse(json) as Partial<UowOrder>;
}

async function loaded(): Promise<UowOrder> {
  const order = await UowOrder.where('Id', 1).first();
  if (!order) {
    throw new Error('order 1 is missing');
  }
  return order;
}

async function refusal<E extends Error = InvalidArgument>(fn: () => unknown, type: abstract new (...args: never[]) => E = InvalidArgument as never): Promise<E> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof type) {
      return e;
    }
    throw e;
  }
  throw new Error('nothing was refused');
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

const entryPoints: Array<[string, (data: Partial<UowOrder>) => Promise<unknown>]> = [
  ['new Model(data)', (data) => Promise.resolve(new UowOrder(data))],
  ['fill(data)', async (data) => (await loaded()).fill(data)],
  ['update(data)', async (data) => (await loaded()).update(data)],
];

describe('fill() refuses a relation value of the wrong shape', function () {
  this.timeout(30000);

  before(() => {
    registerUowConnection();
  });

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    await UowClient.insert({ Name: 'beta' });
    await UowOrder.insert({ Total: 10, client_id: 1 });
  });

  afterEach(() => {
    DI.clearCache();
  });

  for (const [entry, run] of entryPoints) {
    describe(entry, () => {
      for (const value of ['"x"', '{}', '5']) {
        it(`a has-many relation given ${value}`, async () => {
          const e = await refusal(() => run(body(`{"Items":${value}}`)));

          expect(e.message).to.eq(`relation Items of UowOrder takes an array of objects, not ${value === '{}' ? 'an object' : `a ${typeof JSON.parse(value)}`}`);
          expect(e.fieldName).to.eq('Items');
        });
      }

      it('a has-many relation given an array holding a string', async () => {
        const e = await refusal(() => run(body('{"Items":["x"]}')));

        expect(e.message).to.eq('relation Items of UowOrder takes an array of objects, not an array holding a string');
      });

      it('a has-many relation given an array holding null', async () => {
        const e = await refusal(() => run(body('{"Items":[{"Sku":"a"},null]}')));

        expect(e.message).to.eq('relation Items of UowOrder takes an array of objects, not an array holding null');
      });

      for (const value of ['"x"', '{}']) {
        it(`a many-to-many relation given ${value}`, async () => {
          const e = await refusal(() => run(body(`{"Tags":${value}}`)));

          expect(e.message).to.eq(`relation Tags of UowOrder takes an array of objects, not ${value === '{}' ? 'an object' : 'a string'}`);
        });
      }

      for (const [value, shape] of [
        ['"x"', 'a string'],
        ['5', 'a number'],
        ['true', 'a boolean'],
        ['[]', 'an array'],
      ]) {
        it(`a belongs-to relation given ${value}`, async () => {
          const e = await refusal(() => run(body(`{"Client":${value}}`)));

          expect(e.message).to.eq(`relation Client of UowOrder takes an object or a model, not ${shape}`);
        });
      }
    });
  }

  describe('a belongs-to object without the key of its target', () => {
    it('is refused on a loaded model, which keeps its foreign key', async () => {
      const order = await loaded();
      const sent: unknown[][] = [];

      const e = await refusal(async () => sent.push(...(await writes(() => order.update(body('{"Client":{"Name":"z"}}'))))));

      expect(e.message).to.eq('relation Client of UowOrder: an object without the key Id of UowClient cannot replace the related row of a loaded UowOrder; save the new UowClient first and pass its key');
      expect(sent).to.deep.eq([]);
      expect(await rows('uow_order')).to.deep.eq([{ Id: 1, Total: 10, client_id: 1 }]);
    });

    it('is a new target on a new model: save() inserts it and links it', async () => {
      const order = new UowOrder(body('{"Total":5,"Client":{"Name":"z"}}'));

      await order.save();

      expect(await rows('uow_order')).to.deep.eq([
        { Id: 1, Total: 10, client_id: 1 },
        { Id: 2, Total: 5, client_id: 3 },
      ]);
    });

    it('is a new target on a new model that has its key: save() inserts both and links them', async () => {
      const order = new UowOrder(body('{"Id":7,"Total":5,"Client":{"Name":"z"}}'));

      await order.save();

      // insert() leaves an `auto` key to the database, so the row gets 2, not the body's 7
      expect(await rows('uow_order')).to.deep.eq([
        { Id: 1, Total: 10, client_id: 1 },
        { Id: 2, Total: 5, client_id: 3 },
      ]);
    });

    it('on a model built with its key and updated, update() refuses it and writes nothing', async () => {
      const order = new UowOrder(body('{"Id":1,"Total":10,"client_id":1,"Client":{"Name":"z"}}'));
      const sent: unknown[][] = [];

      const e = await refusal(async () => sent.push(...(await writes(() => order.update()))), OrmException);

      expect(e.message).to.eq("update of relation Client of UowOrder needs the owner's key value (client_id)");
      expect(sent).to.deep.eq([]);
      expect(await rows('uow_order')).to.deep.eq([{ Id: 1, Total: 10, client_id: 1 }]);
    });

    it('an empty object leaves the foreign key of a loaded model alone', async () => {
      const order = await loaded();

      expect(await writes(() => order.update(body('{"Client":{},"Total":11}')))).to.deep.eq([['UPDATE `uow_order` SET `Total` = ? WHERE `Id` = ?', [11, 1]]]);
    });

    it('an object with the key re-points a loaded model', async () => {
      const order = await loaded();

      expect(await writes(() => order.update(body('{"Client":{"Id":2}}')))).to.deep.eq([['UPDATE `uow_order` SET `client_id` = ? WHERE `Id` = ?', [2, 1]]]);
    });
  });

  it('a has-many array of objects is still taken: save() inserts the members', async () => {
    const order = new UowOrder(body('{"Total":5,"Items":[{"Sku":"a"}]}'));

    await order.save();

    expect(await rows('uow_order_item')).to.deep.eq([{ Id: 1, Sku: 'a', Qty: null, order_id: 2 }]);
  });
});
