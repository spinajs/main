import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI, Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { InsertBehaviour, ModelHook } from '@spinajs/orm';
import type { ModelHookTarget, ModelRowContext } from '@spinajs/orm';
import { ValidationFailed } from '@spinajs/validation';
import type { CustomFieldInput } from '../src/definition-input.js';
import { CustomFieldDefinitions } from '../src/definitions.js';
import { Customer, CustomerMetadata, failingValues, resetRows, storeValue, storedValues, useCustomFieldsApp } from './fixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const FIELDS: CustomFieldInput[] = [
  { key: 'tier', type: 'string', labels: { en: 'Tier' }, required: true, default: 'basic' },
  { key: 'vip', type: 'boolean', labels: { en: 'VIP' }, required: true },
  { key: 'note', type: 'text', labels: { en: 'Note' } },
];

/** Registered after the hook of the package, as a hook of an application is. Sets nothing unless a test says so. */
@Injectable(ModelHook, { when: (model: ModelHookTarget) => model === Customer })
class AppHook extends ModelHook {
  public static Vip: boolean | undefined;

  public beforeInsert({ instance }: ModelRowContext): void {
    if (instance instanceof Customer) instance.customFields().set('vip', AppHook.Vip);
  }
}

/** A request body: `meta` is not on the type of the row. */
const body = (Name: string, meta?: unknown) => ({ Name, meta });

describe('custom fields of inserts and updates', () => {
  useCustomFieldsApp();

  beforeEach(async () => {
    await resetRows();
    const definitions = await DI.resolve(CustomFieldDefinitions);
    for (const field of FIELDS) await definitions.define('cfx_customers', field);
  });

  const stored = async (id: number) => (await (await Customer.getOrFail(id)).customFields().load()).toObject();
  const names = async () => (await Customer.query().orderBy('Id')).map((c) => c.Name);
  const rollBack = (work: () => Promise<unknown>) =>
    expect(
      new Customer().driver().transaction(async () => {
        await work();
        throw new Error('a later statement failed');
      }),
    ).to.be.rejectedWith(/a later statement failed/);

  const inserted = async (meta: object) => {
    const customer = new Customer(body('dawn', meta));
    await customer.insert();
    return customer;
  };

  describe('an insert', () => {
    it('stores the payload, the defaults and the row', async () => {
      const customer = await inserted({ vip: true, note: 'call first' });
      expect(await storedValues()).to.deep.eq(['cf:note string', 'cf:tier string', 'cf:vip boolean'].map((v) => `customer ${customer.Id} ${v}`));
      expect(await stored(customer.Id)).to.deep.eq({ tier: 'basic', vip: true, note: 'call first' });
      expect(customer.dehydrate()).to.have.property('meta').that.deep.eq({ tier: 'basic', vip: true, note: 'call first' });
      expect(customer.customFields().Changes.size).to.eq(0);
    });

    it('is refused without a required field that has no default, writing nothing', async () => {
      await expect(new Customer(body('dawn')).insert()).to.be.rejectedWith(ValidationFailed);
      expect(await names()).to.deep.eq(['acme', 'bolt', 'cord']);
      expect(await storedValues()).to.deep.eq([]);
    });

    it('takes a value that another before hook sets', async () => {
      AppHook.Vip = true;
      try {
        const customer = new Customer(body('dawn'));
        await customer.insert();
        expect(await stored(customer.Id)).to.deep.eq({ tier: 'basic', vip: true });
      } finally {
        AppHook.Vip = undefined;
      }
    });

    it('writes no row when its fields cannot be stored', async () => {
      const customer = new Customer({ Name: 'dawn' });
      customer._customFields = failingValues(customer).set('vip', true);
      await expect(customer.insert()).to.be.rejectedWith(/the next statement failed/);
      expect(await names()).to.deep.eq(['acme', 'bolt', 'cord']);
    });

    it('of several rows stores the fields of each', async () => {
      await Customer.insert([new Customer(body('dawn', { vip: true })), new Customer(body('echo', { vip: false }))]);
      const [dawn, echo] = await Customer.query().whereIn('Name', ['dawn', 'echo']).orderBy('Name');
      expect([await stored(dawn.Id), await stored(echo.Id)]).to.deep.eq([{ tier: 'basic', vip: true }, { tier: 'basic', vip: false }]);
    });

    it('by save() leaves other new metadata to save()', async () => {
      const customer = new Customer(body('dawn', { vip: true }));
      customer.Metadata['newsletter:opt-in'] = true;
      await customer.save();
      expect(await storedValues()).to.deep.eq(['cf:tier string', 'cf:vip boolean', 'newsletter:opt-in boolean'].map((v) => `customer ${customer.Id} ${v}`));
    });

    it('that was rolled back stores the fields when it is repeated', async () => {
      const customer = new Customer(body('dawn', { vip: true, note: 'a' }));
      await rollBack(() => customer.insert());
      expect(await storedValues()).to.deep.eq([]);
      await customer.insert();
      expect(await names()).to.deep.eq(['acme', 'bolt', 'cord', 'dawn']);
      expect(await stored(customer.Id)).to.deep.eq({ tier: 'basic', vip: true, note: 'a' });
      expect((await storedValues()).length).to.eq(3);
    });

    it('by a save() that failed after it stores the fields when it is repeated, and leaves rows inserted in between alone', async () => {
      const customer = new Customer(body('dawn', { vip: true, note: 'a' }));
      const broken = new CustomerMetadata({ Value: 'no key' });
      customer.Metadata.push(broken);
      await expect(customer.save()).to.be.rejected;
      expect(await names()).to.deep.eq(['acme', 'bolt', 'cord']);
      expect(await storedValues()).to.deep.eq([]);

      // SQLite gives these rows the keys of those that were rolled back.
      await Customer.insert({ Id: 5, Name: 'echo' });
      for (const topic of ['a', 'b', 'c']) await storeValue({ customer_id: 5 }, `newsletter:${topic}`, 'boolean', true);
      customer.Metadata.remove((m) => m === broken);
      await customer.save();
      expect(await stored(customer.Id)).to.deep.eq({ tier: 'basic', vip: true, note: 'a' });
      expect((await storedValues()).filter((v) => v.startsWith('customer 5 '))).to.have.length(3);
    });
  });

  it('an upsert of a row with its key keeps a stored value that has a default', async () => {
    const { Id } = await inserted({ vip: true, tier: 'gold' });
    await new Customer({ Id, ...body('dawn 2', { vip: false }) }).insert(InsertBehaviour.InsertOrUpdate);
    expect(await stored(Id)).to.deep.eq({ tier: 'gold', vip: false });
  });

  describe('an update', () => {
    it('that changes a column stores the fields, any other needs customFields().save()', async () => {
      const customer = await inserted({ vip: false });
      await customer.update(body('dawn 2', { note: 'a' }));
      expect(await stored(customer.Id)).to.deep.eq({ tier: 'basic', vip: false, note: 'a' });

      await customer.update(body('dawn 2', { note: 'b' }));
      expect(await stored(customer.Id)).to.include({ note: 'a' });
      await customer.customFields().save();
      expect(await stored(customer.Id)).to.include({ note: 'b' });
    });

    it('with a refused value leaves the row as it was', async () => {
      const customer = await inserted({ vip: false });
      await expect(customer.update(body('dawn 2', { vip: null }))).to.be.rejectedWith(ValidationFailed);
      expect(await names()).to.include('dawn').and.not.include('dawn 2');
    });

    it('by archive() stores the fields in the transaction of the row', async () => {
      const customer = await inserted({ vip: false });
      customer.fill(body('dawn', { note: 'a' }));
      await customer.archive();
      expect(customer.customFields().Changes.size).to.eq(0);
      customer.fill(body('dawn', { vip: null }));
      await expect(customer.archive()).to.be.rejectedWith(ValidationFailed);
    });

    it('works twice in one transaction', async () => {
      const customer = await inserted({ vip: false, note: 'a' });
      await customer.driver().transaction(async () => {
        await customer.update(body('dawn 2', { vip: true, note: null }));
        await customer.update(body('dawn 3', { note: 'b', tier: 'gold' }));
        expect(customer.customFields().toObject()).to.deep.eq({ tier: 'gold', vip: true, note: 'b' });
      });
      expect(await stored(customer.Id)).to.deep.eq({ tier: 'gold', vip: true, note: 'b' });
      expect(customer.customFields().toObject()).to.deep.eq({ tier: 'gold', vip: true, note: 'b' });
      expect(customer.customFields().Changes.size).to.eq(0);
      expect((await storedValues()).length).to.eq(3);
    });

    it('that a savepoint undid keeps its fields unsaved, and those stored before it saved', async () => {
      const customer = await inserted({ vip: false });
      await customer.driver().transaction(async () => {
        await customer.update(body('dawn 2', { note: 'a' }));
        await rollBack(() => customer.update(body('dawn 3', { tier: 'gold', note: 'b' })));
      });
      expect(await stored(customer.Id)).to.deep.eq({ tier: 'basic', vip: false, note: 'a' });
      expect([...customer.customFields().Changes]).to.deep.eq([['note', 'b'], ['tier', 'gold']]);
      await customer.customFields().save();
      expect(await stored(customer.Id)).to.deep.eq({ tier: 'gold', vip: false, note: 'b' });
    });

    it('keeps its fields when metadata loaded before is synchronized in the same transaction', async () => {
      const customer = await inserted({ vip: false });
      await customer.Metadata.populate();
      await customer.driver().transaction(async () => {
        await customer.update(body('dawn 2', { note: 'a', tier: 'gold' }));
        await customer.Metadata.sync();
      });
      expect(customer.Metadata.map((m) => m.Key)).to.have.members(['cf:vip', 'cf:note', 'cf:tier']);
      expect(await stored(customer.Id)).to.deep.eq({ tier: 'gold', vip: false, note: 'a' });
    });
  });

  describe('fill()', () => {
    it('refuses a meta that is not a plain object', () => {
      for (const meta of ['vip', null, ['vip'], new Date()]) expect(() => new Customer(body('dawn', meta)), String(meta)).to.throw(InvalidArgument, /meta must be an object/);
    });

    it('takes the key of a prototype for an unknown field', async () => {
      const meta: unknown = JSON.parse('{ "vip": true, "__proto__": { "polluted": true }, "constructor": { "prototype": { "polluted": true } } }');
      const error: unknown = await new Customer(body('dawn', meta)).insert().catch((e: unknown) => e);
      if (!(error instanceof ValidationFailed)) throw new Error('not refused');
      expect(error.details.map((d) => d.rule)).to.include('additionalProperties');
      expect(Reflect.get({}, 'polluted')).to.eq(undefined);
      expect(await names()).to.deep.eq(['acme', 'bolt', 'cord']);
    });

    it('drops meta of a model that is not marked', () => {
      const row = new CustomerMetadata({ Key: 'a', ...{ meta: 'vip' } });
      expect(row.Key).to.eq('a');
      expect(row).to.not.have.property('meta');
    });
  });
});
